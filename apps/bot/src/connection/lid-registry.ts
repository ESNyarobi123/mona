import fs from "node:fs";
import path from "node:path";

/**
 * WhatsApp LID ↔ phone-number registry.
 *
 * WhatsApp's LID migration means 1:1 chats increasingly arrive with a
 * `<lidUser>@lid` remoteJid instead of `<number>@s.whatsapp.net`, and Baileys
 * does not reliably attach `senderPn` on them. We learn the mappings ourselves
 * from every place they surface — send results (WhatsApp echoes the recipient's
 * LID), the `lid-mapping.update` event, and resolved incoming messages — and
 * persist them next to the auth session so they survive restarts. Unknown LIDs
 * fall back to an onboarding flow that asks the sender for their phone number.
 */

const MAP_FILE = path.join(
  path.resolve(process.env.BOT_SESSION_PATH ?? "./session"),
  "lid-map.json"
);

type LidMapData = {
  /** lidUser digits → phone digits (E.164-ish, e.g. 255712345678) */
  lidToPhone: Record<string, string>;
  /** phone digits → lidUser digits */
  phoneToLid: Record<string, string>;
  /** LIDs currently in the "asked for their number" onboarding state */
  awaitingPhone: string[];
};

const data: LidMapData = { lidToPhone: {}, phoneToLid: {}, awaitingPhone: [] };
let saveTimer: ReturnType<typeof setTimeout> | null = null;

/** Extract the numeric user part of an @lid JID; null when jid is not an @lid. */
export function lidUser(jid: string): string | null {
  if (jid.endsWith("@lid")) {
    const user = jid.split("@")[0];
    return /^\d+$/.test(user) ? user : null;
  }
  return /^\d+$/.test(jid) ? jid : null;
}

// The map file is tiny — load it synchronously once at import so all lookups
// can stay synchronous (BOT_SESSION_PATH is fixed before the process starts).
try {
  const raw = fs.readFileSync(MAP_FILE, "utf8");
  const parsed = JSON.parse(raw) as Partial<LidMapData>;
  if (parsed.lidToPhone && typeof parsed.lidToPhone === "object") {
    data.lidToPhone = { ...parsed.lidToPhone };
  }
  if (parsed.phoneToLid && typeof parsed.phoneToLid === "object") {
    data.phoneToLid = { ...parsed.phoneToLid };
  }
  if (Array.isArray(parsed.awaitingPhone)) {
    data.awaitingPhone = [...parsed.awaitingPhone];
  }
  if (Object.keys(data.lidToPhone).length > 0) {
    console.log(`[bot] lid registry: ${Object.keys(data.lidToPhone).length} mappings loaded`);
  }
} catch (err) {
  if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
    console.warn("[bot] could not read lid-map.json:", err);
  }
}

function scheduleSave(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    fs.writeFile(MAP_FILE, JSON.stringify(data, null, 2), (err) => {
      if (err) console.warn("[bot] could not save lid-map.json:", err);
    });
  }, 1000);
}

/** Learn/reinforce a lid ↔ phone pair from any source. Safe to call repeatedly. */
export function registerLidPair(phoneDigits: string, lidJid: string): void {
  const lid = lidUser(lidJid);
  const phone = phoneDigits.replace(/\D/g, "");
  if (!lid || phone.length < 9 || phone.length > 15) return;
  if (data.lidToPhone[lid] === phone && data.phoneToLid[phone] === lid) return;
  data.lidToPhone[lid] = phone;
  data.phoneToLid[phone] = lid;
  data.awaitingPhone = data.awaitingPhone.filter((l) => l !== lid);
  scheduleSave();
  console.log(`[bot] lid mapping learned: ${lid}@lid ↔ ${phone}`);
}

/** Resolve an @lid JID (or bare lidUser) to a phone number, if known. */
export function phoneForLid(lidJid: string): string | null {
  const lid = lidUser(lidJid);
  return lid ? data.lidToPhone[lid] ?? null : null;
}

/** Reverse lookup: the LID JID we know for a phone number, if any. */
export function lidForPhone(phoneDigits: string): string | null {
  const lid = data.phoneToLid[phoneDigits.replace(/\D/g, "")];
  return lid ? `${lid}@lid` : null;
}

/** Put an unknown LID into the "asked for their number" onboarding state. */
export function markAwaitingPhone(lidJid: string): void {
  const lid = lidUser(lidJid);
  if (!lid || data.awaitingPhone.includes(lid)) return;
  data.awaitingPhone.push(lid);
  scheduleSave();
}

export function isAwaitingPhone(lidJid: string): boolean {
  const lid = lidUser(lidJid);
  return Boolean(lid && data.awaitingPhone.includes(lid));
}
