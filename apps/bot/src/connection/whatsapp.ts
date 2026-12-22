import fs from "node:fs/promises";
import path from "node:path";
import {
  makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  DisconnectReason,
  type WASocket,
} from "baileys";
import { Boom } from "@hapi/boom";
import qrcode from "qrcode-terminal";
import { botMessage } from "@monana/i18n";
import type { WAMessage } from "baileys";
import { extractPhoneFromMessage, parseProvidedPhone } from "../utils/phone";
import { sessionLocale } from "../services/session.service";
import {
  isAwaitingPhone,
  lidUser,
  markAwaitingPhone,
  phoneForLid,
  registerLidPair,
} from "./lid-registry";
import { setBotState, setConnectedJid, setLatestQr } from "./bot-state";

export type IncomingMessage = {
  from: string;
  phone: string;
  text: string;
};

export type MessageHandler = (
  msg: IncomingMessage,
  reply: (text: string) => Promise<void>
) => Promise<void>;

const SESSION_PATH = path.resolve(process.env.BOT_SESSION_PATH ?? "./session");

let sock: WASocket | null = null;
let messageHandler: MessageHandler | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let connecting = false;

/** Exponential backoff between reconnect attempts; resets on a successful connection. */
const TRANSIENT_BASE_MS = 2000;
const PERMANENT_BASE_MS = 10_000;
const RECONNECT_MAX_MS = 5 * 60 * 1000;
let reconnectAttempts = 0;

function nextBackoffDelay(permanent: boolean): number {
  const base = permanent ? PERMANENT_BASE_MS : TRANSIENT_BASE_MS;
  const delay = Math.min(base * Math.pow(2, reconnectAttempts), RECONNECT_MAX_MS);
  reconnectAttempts += 1;
  return delay;
}

function disconnectCode(lastDisconnect: unknown): number | undefined {
  return (lastDisconnect as { error?: Boom })?.error?.output?.statusCode;
}

/**
 * Permanent disconnects: the linked session is dead — the auth files must be
 * cleared and the number re-linked by scanning a fresh QR (admin /admin/whatsapp).
 */
function isPermanentDisconnect(code: number | undefined): boolean {
  return (
    code === DisconnectReason.loggedOut ||
    code === DisconnectReason.badSession ||
    code === DisconnectReason.multideviceMismatch ||
    code === DisconnectReason.forbidden
  );
}

function shouldReconnect(code: number | undefined): boolean {
  // Another WhatsApp Web/Web session took over — reconnecting would fight it.
  if (code === DisconnectReason.connectionReplaced) return false;
  return true;
}

async function clearAuthSession(): Promise<void> {
  try {
    const files = await fs.readdir(SESSION_PATH);
    await Promise.all(
      files.map((file) => fs.unlink(path.join(SESSION_PATH, file)))
    );
    console.log("[bot] session imefutwa — tafadhali skani QR mpya");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") throw err;
  }
}

function teardownSocket(): void {
  if (!sock) return;
  try {
    sock.ev.removeAllListeners("connection.update");
    sock.ev.removeAllListeners("messages.upsert");
    sock.ev.removeAllListeners("lid-mapping.update");
    sock.ev.removeAllListeners("creds.update");
    sock.end(undefined);
  } catch {
    // ignore teardown errors
  }
  sock = null;
}

function scheduleReconnect(clearSession: boolean, delayMs = TRANSIENT_BASE_MS): void {
  if (!messageHandler) return;
  if (reconnectTimer) clearTimeout(reconnectTimer);

  console.log(
    `[bot] reconnect in ${Math.round(delayMs / 1000)}s${clearSession ? " (session itafutwa kwanza)" : ""}`
  );
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void (async () => {
      try {
        if (clearSession) await clearAuthSession();
        await connectWhatsApp(messageHandler!);
      } catch (err) {
        // Never let a failed reconnect become an unhandled rejection/crash loop.
        console.error("[bot] reconnect attempt failed:", err);
        scheduleReconnect(clearSession, nextBackoffDelay(clearSession));
      }
    })();
  }, delayMs);
}

/**
 * Incoming @lid we cannot yet map to a phone number. WhatsApp accepts sends to
 * the raw @lid JID, so we reply directly: first message gets the onboarding
 * prompt asking for their phone number; the number reply is verified, stored
 * in the lid-registry, and the sender is handed to the normal flow ("menu").
 */
async function handleUnresolvedLid(from: string, rawText: string): Promise<void> {
  if (!sock) return;
  const reply = async (text: string) => {
    await sock!.sendMessage(from, { text });
  };
  const locale = "sw"; // locale unknown until the phone resolves; market default

  if (!isAwaitingPhone(from)) {
    markAwaitingPhone(from);
    console.log(`[bot] unknown lid ${from} — asking for phone number (onboarding)`);
    await reply(botMessage(locale, "lidAskPhone"));
    return;
  }

  const phone = parseProvidedPhone(rawText);
  if (!phone) {
    await reply(botMessage(locale, "lidPhoneInvalid"));
    return;
  }

  registerLidPair(phone, from);
  console.log(`[bot] lid ${from} resolved to ${phone} — opening main menu`);
  await reply(botMessage(locale, "lidPhoneLinked", { phone }));

  try {
    if (messageHandler) {
      await messageHandler({ from, phone, text: "menu" }, reply);
    }
  } catch (err) {
    console.error(`[bot] handler crashed for ${phone}:`, err);
    try {
      await reply(botMessage(locale, "errorGeneric"));
    } catch (replyErr) {
      console.error("[bot] could not deliver error fallback message:", replyErr);
    }
  }
}

async function connectWhatsApp(onMessage: MessageHandler): Promise<WASocket> {
  if (connecting) return sock!;
  connecting = true;

  try {
    teardownSocket();
    setBotState("starting");
    setConnectedJid(null);
    setLatestQr(null);

    const { state, saveCreds } = await useMultiFileAuthState(SESSION_PATH);
    const { version } = await fetchLatestBaileysVersion();

    sock = makeWASocket({ auth: state, version });
    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        setLatestQr(qr);
        qrcode.generate(qr, { small: true });
        console.log("[bot] Scan QR (pia admin dashboard /admin/whatsapp)");
      }

      if (connection === "close") {
        const code = disconnectCode(lastDisconnect);
        const permanent = isPermanentDisconnect(code);
        const reconnect = shouldReconnect(code);

        setConnectedJid(null);
        setLatestQr(null);
        setBotState(permanent ? "logged_out" : "disconnected");

        console.log("[bot] connection closed.", {
          code,
          reconnect,
          permanent,
          attempt: reconnectAttempts + 1,
        });

        if (!reconnect) {
          console.warn(
            "[bot] connectionReplaced — bot haiatarajiwa ku-reconnect (kifaa kingine kimechukua nafasi)."
          );
          return;
        }

        // QR-wait expiry: while the number is still unregistered, WhatsApp times
        // the QR out (~2.5 min). That is expected, not a failure — reconnect at a
        // fixed short delay without growing the backoff, so a fresh, scannable QR
        // is nearly always available on /admin/whatsapp. Backoff keeps its normal
        // behaviour for genuine network failures and after a successful link.
        const registered = Boolean(sock?.authState?.creds?.registered);
        if (code === DisconnectReason.timedOut && !registered) {
          reconnectAttempts = 0;
          console.log(
            "[bot] QR imepitia muda (bado hujalink) — inatengeneza QR mpya sasa hivi"
          );
          scheduleReconnect(false, TRANSIENT_BASE_MS);
          return;
        }

        if (permanent) {
          console.error(
            "[bot] WhatsApp imefunga session moja kwa moja (loggedOut/badSession/forbidden) — " +
              "session itafutwa. NI LAZIMU ku-link tena: skani QR mpya kutoka /admin/whatsapp."
          );
        }

        scheduleReconnect(permanent, nextBackoffDelay(permanent));
      } else if (connection === "open") {
        reconnectAttempts = 0;
        setConnectedJid(sock?.user?.id ?? null);
        console.log("[bot] connected to WhatsApp ✅", sock?.user?.id);
        // Learn our own LID mapping so outgoing routing matches incoming.
        const selfLid = (sock?.user as { lid?: string } | undefined)?.lid;
        if (selfLid && sock?.user?.id) {
          registerLidPair(sock.user.id.split("@")[0], selfLid);
        }
      }
    });

    // Baileys learns LID↔phone pairs from history sync and chat migrations —
    // feed every pair it announces into our registry.
    sock.ev.on("lid-mapping.update", (mapping) => {
      if (mapping?.lid && mapping?.pn) {
        registerLidPair(mapping.pn, mapping.lid);
      }
    });

    sock.ev.on("messages.upsert", async ({ messages, type }) => {
      console.log(`[bot] messages.upsert type=${type} count=${messages.length}`);
      if (!sock) return;
      if (type !== "notify" && type !== "append") return;
      // append = backlog (e.g. sent while the bot was restarting). Recent
      // backlog is real customer traffic — handle it; very old backlog
      // (fresh history syncs) is stale and skipped.
      const minTs = Date.now() / 1000 - 10 * 60;
      for (const m of messages) {
        if (type === "append" && Number(m.messageTimestamp) < minTs) {
          console.log(`[bot] append backlog too old, skipped: ${m.key.remoteJid}`);
          continue;
        }
        console.log(
          `[bot] upsert msg: fromMe=${m.key.fromMe} from=${m.key.remoteJid} hasMsg=${Boolean(m.message)}`
        );
        if (!m.message || m.key.fromMe) continue;
        const from = m.key.remoteJid ?? "";
        if (from.endsWith("@g.us")) continue;
        const text =
          m.message.conversation ?? m.message.extendedTextMessage?.text ?? "";
        if (!text) {
          // Reactions, stickers, media — invisible in logs until now; log the
          // type so "the user says they sent something" cases are diagnosable.
          const kind = Object.keys(m.message)[0] ?? "unknown";
          console.log(`[bot] msg without text from ${from} (${kind}) — skipped`);
          continue;
        }

        const phone = extractPhoneFromMessage(m as WAMessage, phoneForLid);
        if (phone && lidUser(from)) {
          // Resolved under an @lid JID — reinforce the learned mapping.
          registerLidPair(phone, from);
        }
        if (!phone) {
          // Unresolvable @lid: onboarding — reply directly to the LID JID.
          await handleUnresolvedLid(from, text);
          continue;
        }
        console.log(`[bot] msg from ${phone}: ${text.trim().slice(0, 40)}`);
        try {
          await onMessage({ from, phone, text: text.trim() }, async (reply) => {
            await sock!.sendMessage(from, { text: reply });
          });
        } catch (err) {
          // One failing handler must never take the whole process down.
          console.error(`[bot] handler crashed for ${phone}:`, err);
          try {
            await sock!.sendMessage(from, { text: botMessage(sessionLocale(phone), "errorGeneric") });
          } catch (replyErr) {
            console.error("[bot] could not deliver error fallback message:", replyErr);
          }
        }
      }
    });

    return sock;
  } finally {
    connecting = false;
  }
}

export function getSocket(): WASocket | null {
  return sock;
}

export function toJid(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  return digits.includes("@") ? phone : `${digits}@s.whatsapp.net`;
}

export async function sendText(phone: string, text: string): Promise<void> {
  if (!sock) throw new Error("WhatsApp socket haijawa tayari");
  const st = sock.user;
  if (!st) throw new Error("WhatsApp haijaunganishwa — skani QR kwanza");
  const result = await sock.sendMessage(toJid(phone), { text });
  learnLidFromSendResult(phone, result);
}

/**
 * WhatsApp often echoes the recipient's @lid JID in the send result key even
 * though we addressed a @s.whatsapp.net JID — that echo is the most reliable
 * source of LID↔phone pairs, so capture it on every send.
 */
function learnLidFromSendResult(phone: string, result: unknown): void {
  const jid = (result as { key?: { remoteJid?: string } } | undefined)?.key?.remoteJid;
  if (jid?.endsWith("@lid")) {
    registerLidPair(phone, jid);
  }
}

/**
 * Phone-number pairing: request an 8-character code the admin types into
 * WhatsApp → Linked devices → "Link with phone number instead". Avoids the
 * QR camera race entirely — the code stays valid ~1 minute and is typed,
 * not scanned. Requires an open, unregistered socket (QR state).
 */
export async function requestPairCode(phone: string): Promise<string> {
  if (!sock) throw new Error("Bot bado inaungana — jaribu tena baada ya sekunde 10");
  if (sock.authState?.creds?.registered || sock.user) {
    throw new Error("Tayari imeunganishwa — hakuna haja ya kuunganisha tena");
  }
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 9) throw new Error("Namba ya simu si sahihi");
  const code = await sock.requestPairingCode(digits);
  if (!code) throw new Error("Hakuna code — socket bado haiwo tayari, jaribu tena");
  return code;
}

/**
 * Send an image (e.g. payment QR) from a data URL. Caption is optional.
 * Throws if the socket is not connected so callers can fall back to text.
 */
export async function sendImageDataUrl(
  phone: string,
  dataUrl: string,
  caption?: string
): Promise<void> {
  if (!sock?.user) throw new Error("WhatsApp haijaunganishwa");
  const base64 = dataUrl.replace(/^data:image\/\w+;base64,/, "");
  const buffer = Buffer.from(base64, "base64");
  const result = await sock.sendMessage(toJid(phone), { image: buffer, caption });
  learnLidFromSendResult(phone, result);
}

export async function startWhatsApp(onMessage: MessageHandler): Promise<WASocket> {
  messageHandler = onMessage;
  return connectWhatsApp(onMessage);
}
