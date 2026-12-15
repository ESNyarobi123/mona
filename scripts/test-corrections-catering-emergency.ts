/**
 * Corrections tests — package "catering-emergency"
 * A1: admin reject of a catering request requires a reason; saved to adminNote;
 *     bilingual WhatsApp notification; customer sees "Sababu:"/"Reason:".
 * A2: customer cancel requires a reason; saved to cancellationReason; admin sees it.
 * A3: QUOTED catering request shows three options (Pay / Ask before pay / Cancel);
 *     asking creates a CATERING_QUOTE SupportMessage, admin inbox shows context
 *     label + link, reply renders under the request; WhatsApp quote has hint.
 * A4: admin hard-deletes only REJECTED/CANCELLED catering requests (admin-only
 *     POST /api/catering/requests/:id/delete) with confirmation in admin UI.
 * E1: emergency/special order itemized quote (itemsCost + surcharge + deliveryFee)
 *     total = sum; WhatsApp breakdown; linked Order totals; customer breakdown UI;
 *     legacy quotedPrice-only flow preserved.
 *
 * Run: WEB_URL=http://127.0.0.1:3000 npx tsx scripts/test-corrections-catering-emergency.ts
 *
 * Safety: NEVER sends a real WhatsApp message. Every route that triggers a
 * notification (catering reject PATCH, catering/social send-quote, support
 * message/reply) is invoked in-process with BOT_URL pointed at a throwaway local
 * stub on 127.0.0.1:4599. Live web endpoints used are read-only, validate/reject
 * before notify, or are non-notifying (catering cancel DELETE, admin hard delete).
 *
 * TEST-marked records are created directly in the DB and removed in finally.
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const BASE = process.env.WEB_URL ?? "http://localhost:3000";
const REPO = path.resolve(__dirname, "..");
const WEB_CHUNKS = "/app/apps/web/.next/static/chunks";
const STUB_PORT = 4599;
const DB_TUNNEL_NAME = "monana-cateringemergency-tunnel";
const DB_TUNNEL_PORT = Number(process.env.CE_TEST_DB_PORT ?? 15436);
const DOM_PORT = Number(process.env.CE_TEST_DOM_PORT ?? 9342);
const CHROME_PATH = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].find((p): p is string => !!p && existsSync(p));

const ADMIN_ID = "testce_admin";
const ADMIN_PHONE = "255700000930";
const ADMIN_PWD = `TEST-${Math.random().toString(36).slice(2)}-ce`;
const SW_ID = "testce_user_sw";
const SW_PHONE = "255700000931";
const EN_ID = "testce_user_en";
const EN_PHONE = "255700000932";

const CAT_REJECT_SW = "testce_cat_reject_sw";
const CAT_REJECT_EN = "testce_cat_reject_en";
const CAT_REJECT_PENDING = "testce_cat_reject_pending";
const CAT_CANCEL_API = "testce_cat_cancel_api";
const CAT_CANCEL_UI = "testce_cat_cancel_ui";
const CAT_QUOTED = "testce_cat_quoted";
const CAT_QUOTE_WA_SW = "testce_cat_quote_wa_sw";
const CAT_QUOTE_WA_EN = "testce_cat_quote_wa_en";
const CAT_HD_REJECTED = "testce_cat_hd_rejected";
const CAT_HD_CANCELLED = "testce_cat_hd_cancelled";
const CAT_HD_OPEN = "testce_cat_hd_open";
const CAT_HD_UI = "testce_cat_hd_ui";
const SUPPORT_HD = "testce_support_hd";

const ORD_QUOTED = "testce_ord_quoted";
const ORD_CANCEL = "testce_ord_cancel";
const ORD_HD = "testce_ord_hd";
const PAY_QUOTED = "testce_pay_quoted";
const PAY_CANCEL = "testce_pay_cancel";

const SOCIAL_SW = "testce_social_sw";
const SOCIAL_EN = "testce_social_en";
const SOCIAL_LEGACY = "testce_social_legacy";
const SOCIAL_UI = "testce_social_ui";
const SOCIAL_DEFAULTS = "testce_social_defaults";
const SOCIAL_SW_DISH = "TEST Emergency Samaki";
const SOCIAL_EN_DISH = "TEST Emergency Wali";
const SOCIAL_LEGACY_DISH = "TEST Legacy Dish";
const SOCIAL_UI_DISH = "TEST UI Quote Dish";
const SOCIAL_DEFAULTS_DISH = "TEST Defaults Dish";

const REJECT_REASON_SW = "TEST sababu: ukumbi haupatikani";
const REJECT_REASON_EN = "TEST reason: venue unavailable";
const CANCEL_REASON_API = "TEST sababu ya kufuta API";
const CANCEL_REASON_UI = "TEST sababu ya kufuta UI";
const QUESTION = "TEST swali kabla ya kulipa";
const REPLY = "TEST jibu la timu";

type Res<T> = { success: boolean; data?: T; error?: string };

let passed = 0;
let failed = 0;
const failures: string[] = [];

function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    passed++;
    console.log(`  PASS ${name}`);
  } else {
    failed++;
    failures.push(`${name}${detail ? ` — ${detail}` : ""}`);
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function eq(name: string, actual: unknown, expected: unknown) {
  check(
    name,
    actual === expected,
    actual === expected ? "" : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
  );
}

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(msg);
}

// ---- env (never print values) ----
function readEnv(): Record<string, string> {
  const envText = readFileSync(path.join(REPO, ".env"), "utf8");
  const out: Record<string, string> = {};
  for (const line of envText.split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
  return out;
}
const dotenv = readEnv();
if (!dotenv.POSTGRES_USER || !dotenv.POSTGRES_DB || !dotenv.POSTGRES_PASSWORD) {
  console.error("FATAL: POSTGRES_* missing from .env");
  process.exit(2);
}
if (!dotenv.JWT_SECRET || !dotenv.BOT_SHARED_SECRET) {
  console.error("FATAL: JWT_SECRET/BOT_SHARED_SECRET missing from .env");
  process.exit(2);
}
// Must be set BEFORE dynamic imports of @monana/db, route handlers, notifications.
process.env.DATABASE_URL =
  `postgresql://${encodeURIComponent(dotenv.POSTGRES_USER)}:${encodeURIComponent(dotenv.POSTGRES_PASSWORD)}` +
  `@127.0.0.1:${DB_TUNNEL_PORT}/${dotenv.POSTGRES_DB}?schema=public&connection_limit=5`;
process.env.BOT_URL = `http://127.0.0.1:${STUB_PORT}`;
process.env.BOT_SHARED_SECRET = dotenv.BOT_SHARED_SECRET;
process.env.JWT_SECRET = dotenv.JWT_SECRET;
process.env.AUTH_SECRET = dotenv.AUTH_SECRET ?? dotenv.JWT_SECRET;
process.env.API_BASE_URL = `${BASE}/api`;

// ---- psql helpers ----
function psql(sql: string): string[] {
  const out = execFileSync(
    "docker",
    [
      "compose",
      "exec",
      "-T",
      "db",
      "psql",
      "-q",
      "-U",
      dotenv.POSTGRES_USER,
      "-d",
      dotenv.POSTGRES_DB,
      "-t",
      "-A",
      "-v",
      "ON_ERROR_STOP=1",
    ],
    { input: sql, cwd: REPO, encoding: "utf8" }
  );
  return out.split("\n").filter((l) => l.length > 0);
}
function psqlScalar(sql: string): string {
  return psql(sql)[0] ?? "";
}
function pgJson<T>(sql: string): T {
  return JSON.parse(psqlScalar(sql)) as T;
}

// ---- HTTP helpers ----
async function http<T>(
  method: string,
  p: string,
  token?: string,
  body?: unknown,
  extraHeaders?: Record<string, string>
): Promise<{ status: number; json: Res<T> | null; text: string }> {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...extraHeaders,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: Res<T> | null = null;
  try {
    json = JSON.parse(text) as Res<T>;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}
async function api<T>(
  method: string,
  p: string,
  token?: string,
  body?: unknown,
  extraHeaders?: Record<string, string>
): Promise<T> {
  const { status, json, text } = await http<T>(method, p, token, body, extraHeaders);
  if (!json?.success || json.data === undefined) {
    throw new Error(`${method} ${p} -> ${status}: ${json?.error ?? text.slice(0, 120)}`);
  }
  return json.data;
}

// ---- DB tunnel (host tsx -> container db) ----
function waitPort(port: number, timeoutMs = 10000): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const sock = net.connect(port, "127.0.0.1");
      sock.once("connect", () => {
        sock.destroy();
        resolve();
      });
      sock.once("error", () => {
        sock.destroy();
        if (Date.now() - started > timeoutMs) reject(new Error(`DB tunnel port ${port} did not open`));
        else setTimeout(attempt, 150);
      });
    };
    attempt();
  });
}
async function startDbTunnel(): Promise<void> {
  try {
    execFileSync("docker", ["rm", "-f", DB_TUNNEL_NAME], { cwd: REPO, stdio: "ignore" });
  } catch {
    /* none */
  }
  const network = execFileSync(
    "docker",
    ["inspect", "-f", "{{range $k,$v := .NetworkSettings.Networks}}{{$k}}{{end}}", "monana-db"],
    { cwd: REPO, encoding: "utf8" }
  ).trim();
  if (!network) throw new Error("Could not resolve compose network for monana-db");
  const forwarder = `const net=require("net");net.createServer(s=>{const c=net.connect(5432,"db");s.pipe(c);c.pipe(s);s.on("error",()=>s.destroy());c.on("error",()=>c.destroy());}).listen(${DB_TUNNEL_PORT},"0.0.0.0");`;
  execFileSync(
    "docker",
    [
      "run",
      "-d",
      "--rm",
      "--name",
      DB_TUNNEL_NAME,
      "--network",
      network,
      "-p",
      `127.0.0.1:${DB_TUNNEL_PORT}:${DB_TUNNEL_PORT}`,
      "monana-bot:latest",
      "node",
      "-e",
      forwarder,
    ],
    { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
  );
  await waitPort(DB_TUNNEL_PORT);
}
function stopDbTunnel() {
  try {
    execFileSync("docker", ["rm", "-f", DB_TUNNEL_NAME], { cwd: REPO, stdio: "ignore" });
  } catch {
    /* ignore */
  }
}

// ---- WhatsApp stub transport ----
type Capture = { path: string; phone?: string; text?: string; headers: IncomingHttpHeaders };
const stubCaptures: Capture[] = [];
let stubMode: "ok" | "fail503" = "ok";
let stubServer: Server;

function startStub(): Promise<void> {
  stubServer = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(raw || "{}");
      } catch {
        /* ignore */
      }
      stubCaptures.push({
        path: req.url ?? "",
        phone: parsed.phone as string,
        text: parsed.text as string,
        headers: req.headers,
      });
      if (stubMode === "ok") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: true }));
      } else {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: false, error: "stub down" }));
      }
    });
  });
  return new Promise((resolve) => stubServer.listen(STUB_PORT, "127.0.0.1", resolve));
}

function stubSendsTo(phone: string): Capture[] {
  return stubCaptures.filter((c) => c.path === "/send" && c.phone === phone);
}
async function waitStubSend(
  predicate: (c: Capture) => boolean,
  label: string,
  timeoutMs = 6000
): Promise<Capture> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const found = stubCaptures.find((c) => c.path === "/send" && predicate(c));
    if (found) return found;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(
    `Stub did not receive expected ${label} within ${timeoutMs}ms (captures=${stubCaptures.length})`
  );
}

// ---- container bundle grep ----
function containerGrepFiles(patterns: string[], paths: string[] = [WEB_CHUNKS]): string[] {
  for (const p of patterns) {
    if (p.includes("'")) throw new Error("unsupported single quote in grep pattern");
  }
  const args = [
    "compose",
    "exec",
    "-T",
    "web",
    "grep",
    "-rlF",
    ...patterns.flatMap((p) => ["-e", p]),
    ...paths,
  ];
  const r = spawnSync("docker", args, { cwd: REPO, encoding: "utf8" });
  if (r.status === 1) return [];
  if (r.status !== 0) throw new Error(`docker grep failed: ${r.stderr || r.stdout}`);
  return r.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
}

function chunkContainsAll(files: string[], needles: string[]): { ok: boolean; missing: string[] } {
  const missing: string[] = [];
  for (const f of files) {
    const absent: string[] = [];
    for (const n of needles) {
      const r = spawnSync(
        "docker",
        ["compose", "exec", "-T", "web", "grep", "-qF", "-e", n, f],
        { cwd: REPO, encoding: "utf8" }
      );
      if (r.status !== 0) absent.push(n);
    }
    if (absent.length === 0) return { ok: true, missing: [] };
    if (!missing.length) missing.push(...absent);
  }
  return { ok: false, missing };
}

// ---- headless Chrome CDP (live DOM verification) ----
type CdpSend = (method: string, params?: Record<string, unknown>) => Promise<any>;
type ChromeHandle = {
  child: ChildProcess;
  ws: WebSocket;
  profileDir: string;
  send: CdpSend;
  evaluate: <T = unknown>(expression: string) => Promise<T>;
  close: () => Promise<void>;
};

async function launchChrome(): Promise<ChromeHandle> {
  if (!CHROME_PATH) throw new Error("Chrome binary not found");
  const profileDir = mkdtempSync(path.join(os.tmpdir(), "monana-ce-chrome-"));
  const child = spawn(
    CHROME_PATH,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      `--remote-debugging-port=${DOM_PORT}`,
      `--user-data-dir=${profileDir}`,
      "about:blank",
    ],
    { stdio: "ignore" }
  );

  let wsUrl = "";
  const started = Date.now();
  while (Date.now() - started < 15000) {
    try {
      const res = await fetch(`http://127.0.0.1:${DOM_PORT}/json/list`);
      const list = (await res.json()) as { type?: string; webSocketDebuggerUrl?: string }[];
      const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page?.webSocketDebuggerUrl) {
        wsUrl = page.webSocketDebuggerUrl;
        break;
      }
    } catch {
      /* endpoint not up yet */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  if (!wsUrl) {
    try {
      child.kill("SIGKILL");
    } catch {
      /* ignore */
    }
    rmSync(profileDir, { recursive: true, force: true });
    throw new Error("Chrome DevTools endpoint did not open");
  }

  const ws = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("CDP WebSocket open timeout")), 10000);
    ws.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
    ws.addEventListener(
      "error",
      () => {
        clearTimeout(timer);
        reject(new Error("CDP WebSocket error"));
      },
      { once: true }
    );
  });

  let seq = 0;
  const pending = new Map<
    number,
    { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();
  ws.addEventListener("message", (ev) => {
    let msg: { id?: number; result?: unknown; error?: unknown };
    try {
      msg = JSON.parse(String(ev.data));
    } catch {
      return;
    }
    if (typeof msg.id !== "number") return;
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
    else p.resolve(msg.result);
  });
  const send: CdpSend = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 15000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
  await send("Page.enable");
  await send("Runtime.enable");

  const evaluate = async <T = unknown>(expression: string): Promise<T> => {
    const result = (await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })) as {
      result?: { value?: T };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    };
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description ??
          result.exceptionDetails.text ??
          "evaluate failed"
      );
    }
    return result.result?.value as T;
  };

  const close = async () => {
    try {
      ws.close();
    } catch {
      /* ignore */
    }
    try {
      child.kill("SIGKILL");
    } catch {
      /* ignore */
    }
    await new Promise((r) => setTimeout(r, 250));
    try {
      rmSync(profileDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  };

  return { child, ws, profileDir, send, evaluate, close };
}

async function waitForDom<T = boolean>(
  chrome: ChromeHandle,
  expression: string,
  timeoutMs = 15000
): Promise<T> {
  const started = Date.now();
  let lastErr = "";
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await chrome.evaluate<T>(expression);
      if (value) return value;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`DOM wait timeout: ${expression.slice(0, 140)}${lastErr ? ` (${lastErr})` : ""}`);
}

async function setBrowserSession(
  chrome: ChromeHandle,
  token: string,
  user: { id: string; name: string | null; phone: string; role: string },
  opts: { appLocale?: "en" | "sw"; adminLocale?: "en" | "sw" } = {}
) {
  await chrome.send("Page.navigate", { url: `${BASE}/` });
  await waitForDom(chrome, `document.readyState === "complete"`);
  await chrome.evaluate(`(() => {
    localStorage.setItem("monana_token", ${JSON.stringify(token)});
    localStorage.setItem("monana_user", ${JSON.stringify(JSON.stringify(user))});
    localStorage.setItem("monana_locale", ${JSON.stringify(opts.appLocale ?? "en")});
    localStorage.setItem("monana_admin_locale", ${JSON.stringify(opts.adminLocale ?? "en")});
    return true;
  })()`);
}

const SET_INPUT_JS = (selector: string, value: string) => `(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return false;
  const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
  setter.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
})()`;

const SET_SELECT_JS = (selector: string, value: string) => `(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return false;
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
  setter.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
})()`;

function setRowInputJs(rowText: string, testId: string, value: string) {
  return `(() => {
  const row = [...document.querySelectorAll("table.admin-table tbody tr")]
    .find((r) => r.textContent.includes(${JSON.stringify(rowText)}));
  if (!row) return false;
  const el = row.querySelector('[data-testid="${testId}"]');
  if (!el) return false;
  const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
  setter.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
})()`;
}

// ---- cleanup ----
function cleanupTestData() {
  psql(`
    DELETE FROM "KitchenQueue" WHERE "orderId" IN (SELECT id FROM "Order" WHERE id LIKE 'testce_%' OR "userId" LIKE 'testce_%');
    DELETE FROM "OrderItem" WHERE "orderId" IN (SELECT id FROM "Order" WHERE id LIKE 'testce_%' OR "userId" LIKE 'testce_%');
    DELETE FROM "Payment" WHERE id LIKE 'testce_%' OR "orderId" IN (SELECT id FROM "Order" WHERE id LIKE 'testce_%' OR "userId" LIKE 'testce_%');
    DELETE FROM "SupportMessage" WHERE id LIKE 'testce_%' OR "contextId" LIKE 'testce_%' OR phone IN ('${SW_PHONE}','${EN_PHONE}');
    DELETE FROM "CateringRequest" WHERE id LIKE 'testce_%' OR "userId" LIKE 'testce_%' OR "orderId" IN (SELECT id FROM "Order" WHERE id LIKE 'testce_%' OR "userId" LIKE 'testce_%');
    DELETE FROM "RestaurantCustomOrder" WHERE id LIKE 'testce_%' OR "userId" LIKE 'testce_%' OR "orderId" IN (SELECT id FROM "Order" WHERE id LIKE 'testce_%' OR "userId" LIKE 'testce_%');
    DELETE FROM "Order" WHERE id LIKE 'testce_%' OR "userId" LIKE 'testce_%';
    DELETE FROM "User" WHERE id LIKE 'testce_%' OR phone IN ('${ADMIN_PHONE}','${SW_PHONE}','${EN_PHONE}');
  `);
}

async function main() {
  let adminToken = "";
  let swToken = "";
  let enToken = "";
  let chrome: ChromeHandle | null = null;

  await startStub();
  await startDbTunnel();

  try {
    cleanupTestData();

    const bcrypt = (await import("bcryptjs")).default;
    const jwt = (await import("jsonwebtoken")).default;
    const adminHash = await bcrypt.hash(ADMIN_PWD, 10);

    psql(`
      INSERT INTO "User" (id, phone, name, role, password, locale, "createdAt", "updatedAt") VALUES
        ('${ADMIN_ID}', '${ADMIN_PHONE}', 'TEST Admin CateringEmergency', 'ADMIN', '${adminHash}', 'en', now(), now()),
        ('${SW_ID}', '${SW_PHONE}', 'TEST Customer CE SW', 'CUSTOMER', NULL, 'sw', now(), now()),
        ('${EN_ID}', '${EN_PHONE}', 'TEST Customer CE EN', 'CUSTOMER', NULL, 'en', now(), now());

      INSERT INTO "Order" (id, "userId", module, status, channel, subtotal, "deliveryFee", total, address, "paymentTiming", "createdAt", "updatedAt") VALUES
        ('${ORD_QUOTED}', '${SW_ID}', 'CATERING', 'PENDING', 'WEB', 500000, 0, 500000, 'TEST Upanga Hall', 'PAY_NOW', now(), now()),
        ('${ORD_CANCEL}', '${SW_ID}', 'CATERING', 'PENDING', 'WEB', 300000, 0, 300000, 'TEST Mbezi Hall', 'PAY_NOW', now(), now()),
        ('${ORD_HD}', '${SW_ID}', 'CATERING', 'PENDING', 'WEB', 100000, 0, 100000, 'TEST HD Hall', 'PAY_NOW', now(), now());

      INSERT INTO "Payment" (id, "orderId", "userId", amount, method, status, reference, "createdAt", "updatedAt") VALUES
        ('${PAY_QUOTED}', '${ORD_QUOTED}', '${SW_ID}', 500000, 'MANUAL_LIPA_NAMBA', 'PENDING', 'TESTCE-Q1', now(), now()),
        ('${PAY_CANCEL}', '${ORD_CANCEL}', '${SW_ID}', 300000, 'MANUAL_LIPA_NAMBA', 'PENDING', 'TESTCE-Q2', now(), now());

      INSERT INTO "CateringRequest"
        (id, "userId", kind, "eventType", "eventAt", location, "guestCount", status, "quotedPrice", "adminNote", "cancellationReason", "orderId", channel, "createdAt", "updatedAt") VALUES
        ('${CAT_REJECT_SW}', '${SW_ID}', 'CUSTOM_QUOTE', 'WEDDING', now() + interval '5 days', 'TEST Upanga Hall', 50, 'PENDING', NULL, NULL, NULL, NULL, 'WEB', now(), now()),
        ('${CAT_REJECT_EN}', '${EN_ID}', 'CUSTOM_QUOTE', 'CORPORATE', now() + interval '5 days', 'TEST EN Hall', 30, 'PENDING', NULL, NULL, NULL, NULL, 'WEB', now(), now()),
        ('${CAT_REJECT_PENDING}', '${SW_ID}', 'CUSTOM_QUOTE', 'BIRTHDAY', now() + interval '6 days', 'TEST Birthday Hall', 20, 'PENDING', NULL, NULL, NULL, NULL, 'WEB', now(), now()),
        ('${CAT_CANCEL_API}', '${SW_ID}', 'CUSTOM_QUOTE', 'WEDDING', now() + interval '6 days', 'TEST Cancel Hall', 40, 'PENDING', NULL, NULL, NULL, '${ORD_CANCEL}', 'WEB', now(), now()),
        ('${CAT_CANCEL_UI}', '${SW_ID}', 'CUSTOM_QUOTE', 'SEND_OFF', now() + interval '7 days', 'TEST UI Cancel Hall', 25, 'PENDING', NULL, NULL, NULL, NULL, 'WEB', now(), now()),
        ('${CAT_QUOTED}', '${SW_ID}', 'CUSTOM_QUOTE', 'CORPORATE', now() + interval '8 days', 'TEST Quoted Hall', 60, 'QUOTED', 500000, NULL, NULL, '${ORD_QUOTED}', 'WEB', now(), now()),
        ('${CAT_QUOTE_WA_SW}', '${SW_ID}', 'CUSTOM_QUOTE', 'WEDDING', now() + interval '9 days', 'TEST WA Hall', 80, 'PENDING', NULL, NULL, NULL, NULL, 'WEB', now(), now()),
        ('${CAT_QUOTE_WA_EN}', '${EN_ID}', 'CUSTOM_QUOTE', 'WEDDING', now() + interval '9 days', 'TEST WA EN Hall', 70, 'PENDING', NULL, NULL, NULL, NULL, 'WEB', now(), now()),
        ('${CAT_HD_REJECTED}', '${SW_ID}', 'CUSTOM_QUOTE', 'OTHER', now() + interval '10 days', 'TEST HD Rejected Hall', 10, 'REJECTED', NULL, 'TEST reject before delete', NULL, NULL, 'WEB', now(), now()),
        ('${CAT_HD_CANCELLED}', '${SW_ID}', 'CUSTOM_QUOTE', 'OTHER', now() + interval '10 days', 'TEST HD Cancelled Hall', 10, 'CANCELLED', NULL, NULL, 'TEST cancel before delete', '${ORD_HD}', 'WEB', now(), now()),
        ('${CAT_HD_OPEN}', '${SW_ID}', 'CUSTOM_QUOTE', 'OTHER', now() + interval '10 days', 'TEST HD Open Hall', 10, 'PENDING', NULL, NULL, NULL, NULL, 'WEB', now(), now()),
        ('${CAT_HD_UI}', '${SW_ID}', 'CUSTOM_QUOTE', 'OTHER', now() + interval '10 days', 'TEST HD UI Hall', 10, 'CANCELLED', NULL, NULL, 'TEST cancel before delete UI', NULL, 'WEB', now(), now());

      INSERT INTO "SupportMessage" (id, "userId", phone, name, message, status, "contextKind", "contextId", "createdAt") VALUES
        ('${SUPPORT_HD}', '${SW_ID}', '${SW_PHONE}', 'TEST Customer CE SW', 'TEST linked message', 'OPEN', 'CATERING_QUOTE', '${CAT_HD_REJECTED}', now());

      INSERT INTO "RestaurantCustomOrder"
        (id, "userId", "dishName", "specialRequirements", "requestedFor", status, channel, address, "quotedPrice", "itemsCost", surcharge, "deliveryFee", "adminNote", "orderId", "createdAt", "updatedAt") VALUES
        ('${SOCIAL_SW}', '${SW_ID}', '${SOCIAL_SW_DISH}', 'TEST extra spicy', now() + interval '1 day', 'PENDING', 'WEB', 'TEST Mtaa 1', NULL, NULL, NULL, NULL, NULL, NULL, now(), now()),
        ('${SOCIAL_EN}', '${EN_ID}', '${SOCIAL_EN_DISH}', NULL, now() + interval '1 day', 'PENDING', 'WEB', NULL, NULL, NULL, NULL, NULL, NULL, NULL, now(), now()),
        ('${SOCIAL_LEGACY}', '${SW_ID}', '${SOCIAL_LEGACY_DISH}', NULL, now() + interval '1 day', 'PENDING', 'WEB', NULL, NULL, NULL, NULL, NULL, NULL, NULL, now(), now()),
        ('${SOCIAL_UI}', '${SW_ID}', '${SOCIAL_UI_DISH}', NULL, now() + interval '1 day', 'PENDING', 'WEB', NULL, NULL, NULL, NULL, NULL, NULL, NULL, now(), now()),
        ('${SOCIAL_DEFAULTS}', '${SW_ID}', '${SOCIAL_DEFAULTS_DISH}', NULL, now() + interval '1 day', 'PENDING', 'WEB', NULL, NULL, NULL, NULL, NULL, NULL, NULL, now(), now());
    `);

    const login = await http<{ token: string; user: { id: string; role: string } }>(
      "POST",
      "/api/auth/login",
      undefined,
      { phone: ADMIN_PHONE, password: ADMIN_PWD }
    );
    adminToken = login.json?.data?.token ?? "";
    check(
      "setup: TEST admin login via /api/auth/login",
      !!adminToken && login.json?.data?.user?.role === "ADMIN",
      login.json?.error ?? `HTTP ${login.status}`
    );
    swToken = jwt.sign({ sub: SW_ID, role: "CUSTOMER", phone: SW_PHONE }, dotenv.JWT_SECRET, {
      expiresIn: "1h",
    });
    enToken = jwt.sign({ sub: EN_ID, role: "CUSTOMER", phone: EN_PHONE }, dotenv.JWT_SECRET, {
      expiresIn: "1h",
    });

    // In-process route handlers (notification paths hit the local stub, never real WhatsApp).
    const cateringIdRoute = await import("../apps/web/app/api/catering/requests/[id]/route");
    const cateringDeleteRoute = await import("../apps/web/app/api/catering/requests/[id]/delete/route");
    const cateringSendQuoteRoute = await import(
      "../apps/web/app/api/catering/requests/[id]/send-quote/route"
    );
    const socialSendQuoteRoute = await import(
      "../apps/web/app/api/restaurant/social-orders/[id]/send-quote/route"
    );
    const supportMessagesRoute = await import("../apps/web/app/api/support/messages/route");
    const supportReplyRoute = await import("../apps/web/app/api/support/messages/[id]/reply/route");

    type Handler = (req: Request, ctx?: unknown) => Promise<Response> | Response;
    async function invoke(
      handler: Handler,
      req: Request,
      ctx?: unknown
    ): Promise<{ status: number; json: { success: boolean; data?: unknown; error?: string } | null }> {
      const res = await handler(req, ctx);
      const text = await res.text();
      let json: { success: boolean; data?: unknown; error?: string } | null = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      return { status: res.status, json };
    }
    const headersFor = (token?: string) => ({
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    });
    const patchCatering = (id: string, body: unknown, token = adminToken) =>
      invoke(
        cateringIdRoute.PATCH as unknown as Handler,
        new Request(`http://localhost/api/catering/requests/${id}`, {
          method: "PATCH",
          headers: headersFor(token),
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ id }) }
      );
    const supportPost = (body: unknown, token?: string) =>
      invoke(
        supportMessagesRoute.POST as unknown as Handler,
        new Request("http://localhost/api/support/messages", {
          method: "POST",
          headers: headersFor(token),
          body: JSON.stringify(body),
        })
      );
    const supportReply = (id: string, reply: string, token = adminToken) =>
      invoke(
        supportReplyRoute.POST as unknown as Handler,
        new Request(`http://localhost/api/support/messages/${id}/reply`, {
          method: "POST",
          headers: headersFor(token),
          body: JSON.stringify({ reply }),
        }),
        { params: Promise.resolve({ id }) }
      );
    const cateringSendQuote = (id: string, body: unknown, token = adminToken) =>
      invoke(
        cateringSendQuoteRoute.POST as unknown as Handler,
        new Request(`http://localhost/api/catering/requests/${id}/send-quote`, {
          method: "POST",
          headers: headersFor(token),
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ id }) }
      );
    const socialSendQuote = (id: string, body: unknown, token = adminToken) =>
      invoke(
        socialSendQuoteRoute.POST as unknown as Handler,
        new Request(`http://localhost/api/restaurant/social-orders/${id}/send-quote`, {
          method: "POST",
          headers: headersFor(token),
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ id }) }
      );

    // 0) Migration columns present + pages respond over live HTTP.
    const cols = psqlScalar(`
      SELECT count(*) FROM information_schema.columns
      WHERE (table_name = 'CateringRequest' AND column_name = 'cancellationReason')
         OR (table_name = 'RestaurantCustomOrder' AND column_name IN ('itemsCost','surcharge','deliveryFee'));
    `);
    check("setup: migration columns exist in DB (cancellationReason + 3 quote fields)", cols === "4", `count=${cols}`);
    for (const route of [
      "/catering/requests",
      "/admin/catering",
      "/admin/messages",
      "/admin/restaurant/social-orders",
      "/restaurant/social-order/requests",
      `/account/orders/${ORD_QUOTED}`,
    ]) {
      const res = await fetch(`${BASE}${route}`);
      check(`page: GET ${route} responds 200`, res.status === 200, `status=${res.status}`);
    }

    // ══════════════════════════════════════════════════════════════
    console.log("\n== A1 — admin reject requires reason + customer sees it ==\n");
    // ══════════════════════════════════════════════════════════════
    const noReason = await http<unknown>(
      "PATCH",
      `/api/catering/requests/${CAT_REJECT_SW}`,
      adminToken,
      { status: "REJECTED" }
    );
    check(
      "A1 API: PATCH REJECTED without adminNote is rejected (400)",
      noReason.status === 400 && /sababu/i.test(noReason.json?.error ?? ""),
      `status=${noReason.status} error=${noReason.json?.error ?? ""}`
    );
    const afterNoReason = pgJson<{ status: string; adminNote: string | null }>(
      `SELECT json_build_object('status', status, 'adminNote', "adminNote")::text FROM "CateringRequest" WHERE id = '${CAT_REJECT_SW}';`
    );
    check(
      "A1 DB: catering request unchanged after missing-reason attempt",
      afterNoReason.status === "PENDING" && afterNoReason.adminNote === null,
      JSON.stringify(afterNoReason)
    );

    const blankReason = await http<unknown>(
      "PATCH",
      `/api/catering/requests/${CAT_REJECT_SW}`,
      adminToken,
      { status: "REJECTED", adminNote: "   \t  " }
    );
    check(
      "A1 API: PATCH REJECTED with whitespace-only adminNote is rejected (400)",
      blankReason.status === 400 && /sababu/i.test(blankReason.json?.error ?? ""),
      `status=${blankReason.status} error=${blankReason.json?.error ?? ""}`
    );

    const nonAdminReject = await http<unknown>(
      "PATCH",
      `/api/catering/requests/${CAT_REJECT_SW}`,
      swToken,
      { status: "REJECTED", adminNote: REJECT_REASON_SW }
    );
    check(
      "A1 API: customer cannot PATCH catering status (403)",
      nonAdminReject.status === 403,
      `status=${nonAdminReject.status}`
    );

    stubCaptures.length = 0;
    stubMode = "ok";
    const rejectSw = await patchCatering(CAT_REJECT_SW, {
      status: "REJECTED",
      adminNote: `  ${REJECT_REASON_SW}  `,
    });
    const rejectSwData = (rejectSw.json?.data ?? {}) as {
      id?: string;
      status?: string;
      adminNote?: string | null;
    };
    check(
      "A1 API: admin PATCH REJECTED with reason saves status REJECTED + trimmed adminNote",
      rejectSw.status === 200 &&
        rejectSwData.id === CAT_REJECT_SW &&
        rejectSwData.status === "REJECTED" &&
        rejectSwData.adminNote === REJECT_REASON_SW,
      `status=${rejectSw.status} bodyStatus=${rejectSwData.status} note=${rejectSwData.adminNote ?? ""} error=${rejectSw.json?.error ?? ""}`
    );
    const sendSw = stubSendsTo(SW_PHONE);
    check(
      "A1 notify SW: WhatsApp bridge called once with SW rejection + Sababu reason",
      sendSw.length === 1 &&
        (sendSw[0].text ?? "").includes("Ombi lako la catering") &&
        (sendSw[0].text ?? "").includes("limekataliwa") &&
        (sendSw[0].text ?? "").includes(`Sababu: ${REJECT_REASON_SW}`) &&
        !!sendSw[0].headers["x-bot-shared-secret"],
      `count=${sendSw.length} text=${sendSw[0]?.text ?? "<none>"}`
    );
    const dbRejectedSw = pgJson<{ status: string; adminNote: string | null }>(
      `SELECT json_build_object('status', status, 'adminNote', "adminNote")::text FROM "CateringRequest" WHERE id = '${CAT_REJECT_SW}';`
    );
    check(
      "A1 DB: persisted status REJECTED + adminNote reason",
      dbRejectedSw.status === "REJECTED" && dbRejectedSw.adminNote === REJECT_REASON_SW,
      JSON.stringify(dbRejectedSw)
    );

    stubCaptures.length = 0;
    const rejectEn = await patchCatering(CAT_REJECT_EN, {
      status: "REJECTED",
      adminNote: REJECT_REASON_EN,
    });
    const sendEn = stubSendsTo(EN_PHONE);
    check(
      "A1 notify EN: English rejection message includes Reason + reason",
      rejectEn.status === 200 &&
        sendEn.length === 1 &&
        (sendEn[0].text ?? "").includes("Your catering request") &&
        (sendEn[0].text ?? "").includes("has been rejected") &&
        (sendEn[0].text ?? "").includes(`Reason: ${REJECT_REASON_EN}`),
      `status=${rejectEn.status} text=${sendEn[0]?.text ?? "<none>"}`
    );

    const custList = await http<{
      items: { id: string; status: string; adminNote: string | null; cancellationReason: string | null }[];
    }>("GET", `/api/catering/requests?userId=${SW_ID}`, swToken);
    const custRow = (custList.json?.data?.items ?? []).find((r) => r.id === CAT_REJECT_SW);
    check(
      "A1 API customer list: includes status REJECTED + adminNote reason",
      custList.status === 200 &&
        !!custRow &&
        custRow.status === "REJECTED" &&
        custRow.adminNote === REJECT_REASON_SW,
      `status=${custList.status} row=${JSON.stringify(custRow)}`
    );
    const custDetail = await http<{ id: string; status: string; adminNote: string | null }>(
      "GET",
      `/api/catering/requests/${CAT_REJECT_SW}`,
      swToken
    );
    check(
      "A1 API customer detail: includes status REJECTED + adminNote reason",
      custDetail.status === 200 &&
        custDetail.json?.data?.status === "REJECTED" &&
        custDetail.json?.data?.adminNote === REJECT_REASON_SW,
      `status=${custDetail.status} note=${custDetail.json?.data?.adminNote ?? ""}`
    );
    const adminRejectedList = await http<{ items: { id: string; adminNote: string | null }[] }>(
      "GET",
      "/api/catering/requests?status=REJECTED",
      adminToken
    );
    check(
      "A1 API admin list: status=REJECTED returns the request with reason",
      adminRejectedList.status === 200 &&
        (adminRejectedList.json?.data?.items ?? []).some(
          (r) => r.id === CAT_REJECT_SW && r.adminNote === REJECT_REASON_SW
        ),
      `status=${adminRejectedList.status}`
    );

    const catSvcSrc = readFileSync(path.join(REPO, "services/catering/requests.ts"), "utf8");
    const catRouteSrc = readFileSync(
      path.join(REPO, "apps/web/app/api/catering/requests/[id]/route.ts"),
      "utf8"
    );
    const notifSrc = readFileSync(path.join(REPO, "services/notifications/index.ts"), "utf8");
    const custCatSrc = readFileSync(
      path.join(REPO, "apps/web/components/customer/CateringRequestsView.tsx"),
      "utf8"
    );
    const adminCatSrc = readFileSync(
      path.join(REPO, "apps/web/app/(admin)/admin/catering/page.tsx"),
      "utf8"
    );
    const adminI18nSrc = readFileSync(path.join(REPO, "apps/web/lib/admin-i18n.ts"), "utf8");
    const webI18nSrc = readFileSync(path.join(REPO, "apps/web/lib/i18n-messages.ts"), "utf8");

    check(
      "A1 source: service requires non-empty note on REJECTED",
      /if\s*\(\s*status\s*===\s*\"REJECTED\"\s*&&\s*!note\s*\)/.test(catSvcSrc) &&
        catSvcSrc.includes("adminNote: note")
    );
    check(
      "A1 source: route awaits notifyCustomerCateringRejected with adminNote reason",
      catRouteSrc.includes("notifyCustomerCateringRejected") &&
        catRouteSrc.includes("reason: updated.adminNote")
    );
    check(
      "A1 source: notifications has bilingual EN+SW catering rejection copy",
      notifSrc.includes("export async function notifyCustomerCateringRejected") &&
        notifSrc.includes("Sababu: ${reason}") &&
        notifSrc.includes("Reason: ${reason}")
    );
    check(
      "A1 UI source: customer card renders Sababu/Reason; admin modal requires reason",
      custCatSrc.includes('data-testid="catering-reject-reason"') &&
        custCatSrc.includes('t("cateringRejectReason")') &&
        adminCatSrc.includes('data-testid="catering-reject-modal"') &&
        adminCatSrc.includes('data-testid="catering-reject-reason"') &&
        adminCatSrc.includes('data-testid="catering-reject-confirm"') &&
        adminCatSrc.includes('data-testid="catering-reject-error"') &&
        adminCatSrc.includes('data-testid="catering-reject-reason-display"') &&
        adminCatSrc.includes('openReject(row)')
    );
    check(
      "A1 i18n: EN+SW twins for customer reject reason and admin reject modal",
      /cateringRejectReason:\s*\{\s*en:\s*"Reason",\s*sw:\s*"Sababu"\s*\}/.test(webI18nSrc) &&
        /cateringRejectTitle:\s*\{\s*en:\s*"Reject catering request",\s*sw:\s*"Kataa ombi la catering"\s*\}/.test(
          adminI18nSrc
        ) &&
        /cateringRejectReasonRequired:\s*\{\s*en:[^}]*sw:/.test(adminI18nSrc)
    );
    const adminCatChunks = containerGrepFiles(["catering-reject-modal"]).filter((f) =>
      f.includes("admin/catering/page")
    );
    const adminCatChunkCheck = adminCatChunks.length
      ? chunkContainsAll(adminCatChunks, [
          "catering-reject-modal",
          "catering-reject-reason",
          "catering-reject-confirm",
          "catering-reject-error",
          "catering-reject-reason-display",
        ])
      : { ok: false, missing: ["catering-reject-modal"] };
    check(
      "A1 bundle: built admin catering chunk contains reject modal/reason/error testids",
      adminCatChunkCheck.ok,
      `missing=${adminCatChunkCheck.missing.join(",")}`
    );

    // ══════════════════════════════════════════════════════════════
    console.log("\n== A2 — customer cancel requires reason + admin sees it ==\n");
    // ══════════════════════════════════════════════════════════════
    const cancelNoBody = await http<unknown>(
      "DELETE",
      `/api/catering/requests/${CAT_CANCEL_API}`,
      swToken
    );
    check(
      "A2 API: DELETE cancel without reason is rejected (400)",
      cancelNoBody.status === 400 && /sababu/i.test(cancelNoBody.json?.error ?? ""),
      `status=${cancelNoBody.status} error=${cancelNoBody.json?.error ?? ""}`
    );
    const cancelBlank = await http<unknown>(
      "DELETE",
      `/api/catering/requests/${CAT_CANCEL_API}`,
      swToken,
      { reason: "   \t " }
    );
    check(
      "A2 API: DELETE cancel with whitespace reason is rejected (400)",
      cancelBlank.status === 400 && /sababu/i.test(cancelBlank.json?.error ?? ""),
      `status=${cancelBlank.status} error=${cancelBlank.json?.error ?? ""}`
    );
    const cancelWrongUser = await http<unknown>(
      "DELETE",
      `/api/catering/requests/${CAT_CANCEL_API}`,
      enToken,
      { reason: "TEST other user" }
    );
    check(
      "A2 API: another customer cannot cancel the request",
      cancelWrongUser.status >= 400 && cancelWrongUser.status < 500,
      `status=${cancelWrongUser.status} error=${cancelWrongUser.json?.error ?? ""}`
    );
    const preCancel = pgJson<{ status: string; cancellationReason: string | null }>(
      `SELECT json_build_object('status', status, 'cancellationReason', "cancellationReason")::text FROM "CateringRequest" WHERE id = '${CAT_CANCEL_API}';`
    );
    check(
      "A2 DB: rejected cancel attempts leave request PENDING with null reason",
      preCancel.status === "PENDING" && preCancel.cancellationReason === null,
      JSON.stringify(preCancel)
    );

    const cancelled = await http<{
      id: string;
      status: string;
      cancellationReason: string | null;
    }>("DELETE", `/api/catering/requests/${CAT_CANCEL_API}`, swToken, {
      reason: `  ${CANCEL_REASON_API}  `,
    });
    check(
      "A2 API: DELETE cancel with reason saves status CANCELLED + trimmed cancellationReason",
      cancelled.status === 200 &&
        cancelled.json?.data?.id === CAT_CANCEL_API &&
        cancelled.json?.data?.status === "CANCELLED" &&
        cancelled.json?.data?.cancellationReason === CANCEL_REASON_API,
      `status=${cancelled.status} body=${JSON.stringify(cancelled.json?.data)} error=${cancelled.json?.error ?? ""}`
    );
    const dbCancelled = pgJson<{ status: string; cancellationReason: string | null }>(
      `SELECT json_build_object('status', status, 'cancellationReason', "cancellationReason")::text FROM "CateringRequest" WHERE id = '${CAT_CANCEL_API}';`
    );
    check(
      "A2 DB: persisted status CANCELLED + cancellationReason",
      dbCancelled.status === "CANCELLED" && dbCancelled.cancellationReason === CANCEL_REASON_API,
      JSON.stringify(dbCancelled)
    );
    const linkedOrderStatus = psqlScalar(`SELECT status FROM "Order" WHERE id = '${ORD_CANCEL}';`);
    check(
      "A2 DB: linked Order marked CANCELLED on customer cancel",
      linkedOrderStatus === "CANCELLED",
      linkedOrderStatus
    );
    const custCancelList = await http<{
      items: { id: string; status: string; cancellationReason: string | null }[];
    }>("GET", `/api/catering/requests?userId=${SW_ID}`, swToken);
    const cancelRow = (custCancelList.json?.data?.items ?? []).find((r) => r.id === CAT_CANCEL_API);
    check(
      "A2 API customer list: includes status CANCELLED + cancellationReason",
      custCancelList.status === 200 &&
        !!cancelRow &&
        cancelRow.status === "CANCELLED" &&
        cancelRow.cancellationReason === CANCEL_REASON_API,
      `status=${custCancelList.status} row=${JSON.stringify(cancelRow)}`
    );
    const adminCancelList = await http<{ items: { id: string; cancellationReason: string | null }[] }>(
      "GET",
      "/api/catering/requests?status=CANCELLED",
      adminToken
    );
    check(
      "A2 API admin list: status=CANCELLED returns the request with cancellationReason",
      adminCancelList.status === 200 &&
        (adminCancelList.json?.data?.items ?? []).some(
          (r) => r.id === CAT_CANCEL_API && r.cancellationReason === CANCEL_REASON_API
        ),
      `status=${adminCancelList.status}`
    );

    const schemaSrc = readFileSync(path.join(REPO, "prisma/schema.prisma"), "utf8");
    const migrationA2Src = readFileSync(
      path.join(REPO, "prisma/migrations/20261215110000_catering_cancel_reason/migration.sql"),
      "utf8"
    );
    check(
      "A2 schema+migration: CateringRequest.cancellationReason added",
      schemaSrc.includes("cancellationReason  String?") &&
        /ALTER TABLE "CateringRequest" ADD COLUMN IF NOT EXISTS "cancellationReason" TEXT/.test(
          migrationA2Src
        )
    );
    check(
      "A2 source: service requires non-empty cancellationReason and saves it",
      /const cancellationReason = reason\?\.trim\(\) \?\? "";/.test(catSvcSrc) &&
        /if\s*\(\s*!cancellationReason\s*\)/.test(catSvcSrc) &&
        catSvcSrc.includes("status: \"CANCELLED\", cancellationReason")
    );
    check(
      "A2 UI source: customer cancel form requires reason; admin shows cancellationReason",
      custCatSrc.includes('data-testid="catering-cancel-request"') &&
        custCatSrc.includes('data-testid="catering-cancel-form"') &&
        custCatSrc.includes('data-testid="catering-cancel-reason-input"') &&
        custCatSrc.includes('data-testid="catering-cancel-reason-error"') &&
        custCatSrc.includes('data-testid="catering-cancel-reason"') &&
        adminCatSrc.includes('data-testid="catering-cancel-reason-display"')
    );
    check(
      "A2 i18n: EN+SW twins for cancel reason labels/errors",
      /cateringCancelReason:\s*\{\s*en:\s*"Cancellation reason",\s*sw:\s*"Sababu ya kufuta"\s*\}/.test(
        webI18nSrc
      ) &&
        /cateringCancelReasonRequired:\s*\{\s*en:[^}]*sw:/.test(webI18nSrc) &&
        /cateringCancelReasonShort:\s*\{\s*en:\s*"Cancellation reason",\s*sw:\s*"Sababu ya kufuta"\s*\}/.test(
          adminI18nSrc
        )
    );
    const custCatChunks = containerGrepFiles(["catering-cancel-reason-input"]).filter((f) =>
      f.includes("catering/requests/page")
    );
    const custCatChunkCheck = custCatChunks.length
      ? chunkContainsAll(custCatChunks, [
          "catering-cancel-request",
          "catering-cancel-form",
          "catering-cancel-reason-input",
          "catering-cancel-reason-submit",
          "catering-cancel-reason-error",
          "catering-cancel-reason",
        ])
      : { ok: false, missing: ["catering-cancel-reason-input"] };
    check(
      "A2 bundle: built customer catering chunk contains cancel reason testids",
      custCatChunkCheck.ok,
      `missing=${custCatChunkCheck.missing.join(",")}`
    );

    // ══════════════════════════════════════════════════════════════
    console.log("\n== A3 — quoted request: Pay / Ask before pay / Cancel + support thread ==\n");
    // ══════════════════════════════════════════════════════════════
    stubCaptures.length = 0;
    stubMode = "ok";
    const cateringQuoteSw = await cateringSendQuote(CAT_QUOTE_WA_SW, { quotedPrice: 750000 });
    const cqSwData = (cateringQuoteSw.json?.data ?? {}) as {
      status?: string;
      quotedPrice?: string | number;
      orderId?: string;
    };
    check(
      "A3 API: admin send-quote marks request QUOTED with price and pay link",
      cateringQuoteSw.status === 200 &&
        cqSwData.status === "QUOTED" &&
        Number(cqSwData.quotedPrice) === 750000 &&
        !!cqSwData.orderId,
      `status=${cateringQuoteSw.status} data=${JSON.stringify(cqSwData)} error=${cateringQuoteSw.json?.error ?? ""}`
    );
    const catQuoteSendSw = await waitStubSend(
      (c) => c.phone === SW_PHONE && (c.text ?? "").includes("TZS 750,000"),
      "SW catering quote message"
    );
    check(
      "A3 WhatsApp SW quote: includes price, pay URL and exact support hint",
      (catQuoteSendSw.text ?? "").includes("Monana Catering") &&
        (catQuoteSendSw.text ?? "").includes("TZS 750,000") &&
        (catQuoteSendSw.text ?? "").includes(`/pay/${cqSwData.orderId}`) &&
        (catQuoteSendSw.text ?? "").includes(
          "Una maswali? Jibu ujumbe huu au tumia ukurasa wa support."
        ),
      `text=${catQuoteSendSw.text ?? "<none>"}`
    );

    stubCaptures.length = 0;
    const cateringQuoteEn = await cateringSendQuote(CAT_QUOTE_WA_EN, { quotedPrice: 650000 });
    const cqEnData = (cateringQuoteEn.json?.data ?? {}) as { orderId?: string };
    const catQuoteSendEn = await waitStubSend(
      (c) => c.phone === EN_PHONE && (c.text ?? "").includes("TZS 650,000"),
      "EN catering quote message"
    );
    check(
      "A3 WhatsApp EN quote: includes price, pay URL and EN support hint",
      cateringQuoteEn.status === 200 &&
        (catQuoteSendEn.text ?? "").includes("TZS 650,000") &&
        (catQuoteSendEn.text ?? "").includes(`/pay/${cqEnData.orderId}`) &&
        (catQuoteSendEn.text ?? "").includes(
          "Questions? Reply to this message or use the support page."
        ),
      `status=${cateringQuoteEn.status} text=${catQuoteSendEn.text ?? "<none>"}`
    );

    const quotedList = await http<{ items: { id: string; status: string; orderId: string | null }[] }>(
      "GET",
      `/api/catering/requests?userId=${SW_ID}`,
      swToken
    );
    const quotedRow = (quotedList.json?.data?.items ?? []).find((r) => r.id === CAT_QUOTED);
    check(
      "A3 API: QUOTED request exposed with orderId for Pay link",
      quotedList.status === 200 &&
        !!quotedRow &&
        quotedRow.status === "QUOTED" &&
        quotedRow.orderId === ORD_QUOTED,
      `status=${quotedList.status} row=${JSON.stringify(quotedRow)}`
    );

    const messagesBefore = await http<{ id: string; contextId: string | null }[]>(
      "GET",
      "/api/support/messages",
      swToken
    );
    check(
      "A3 setup: no support messages for this request before asking",
      messagesBefore.status === 200 &&
        Array.isArray(messagesBefore.json?.data) &&
        !(messagesBefore.json?.data ?? []).some((m) => m.contextId === CAT_QUOTED),
      `status=${messagesBefore.status}`
    );

    stubCaptures.length = 0;
    const askCreated = await supportPost(
      {
        name: "TEST Customer CE SW",
        phone: SW_PHONE,
        message: QUESTION,
        contextKind: "CATERING_QUOTE",
        contextId: CAT_QUOTED,
      },
      swToken
    );
    const askData = (askCreated.json?.data ?? {}) as {
      id?: string;
      userId?: string | null;
      phone?: string;
      message?: string;
      status?: string;
      contextKind?: string | null;
      contextId?: string | null;
    };
    check(
      "A3 API ask: creates SupportMessage with contextKind CATERING_QUOTE + contextId request id",
      askCreated.status === 201 &&
        !!askData.id &&
        askData.userId === SW_ID &&
        askData.phone === SW_PHONE &&
        askData.message === QUESTION &&
        askData.status === "OPEN" &&
        askData.contextKind === "CATERING_QUOTE" &&
        askData.contextId === CAT_QUOTED,
      `status=${askCreated.status} data=${JSON.stringify(askData)} error=${askCreated.json?.error ?? ""}`
    );
    const askDb = pgJson<{ status: string; contextKind: string | null; contextId: string | null }>(
      `SELECT json_build_object('status', status, 'contextKind', "contextKind", 'contextId', "contextId")::text FROM "SupportMessage" WHERE id = '${askData.id}';`
    );
    check(
      "A3 DB: SupportMessage saved OPEN with CATERING_QUOTE context",
      askDb.status === "OPEN" &&
        askDb.contextKind === "CATERING_QUOTE" &&
        askDb.contextId === CAT_QUOTED,
      JSON.stringify(askDb)
    );
    const quotedAfterAsk = psqlScalar(
      `SELECT status FROM "CateringRequest" WHERE id = '${CAT_QUOTED}';`
    );
    check(
      "A3 DB: catering request stays QUOTED after customer asks a question",
      quotedAfterAsk === "QUOTED",
      quotedAfterAsk
    );
    const adminAskSend = stubCaptures.find(
      (c) => c.path === "/send" && (c.text ?? "").includes(QUESTION)
    );
    check(
      "A3 notify admin: support question alert sent with context line",
      !!adminAskSend &&
        (adminAskSend.text ?? "").includes(QUESTION) &&
        (adminAskSend.text ?? "").includes("Muktadha: CATERING_QUOTE"),
      `captures=${stubCaptures.length}`
    );

    const custSupportAfterAsk = await http<
      { id: string; message: string; reply: string | null; status: string; contextKind: string | null; contextId: string | null }[]
    >("GET", "/api/support/messages", swToken);
    const askedRow = (custSupportAfterAsk.json?.data ?? []).find(
      (m) => m.id === askData.id
    );
    check(
      "A3 API customer messages: GET returns the question tied to the catering request",
      custSupportAfterAsk.status === 200 &&
        !!askedRow &&
        askedRow.message === QUESTION &&
        askedRow.reply === null &&
        askedRow.contextKind === "CATERING_QUOTE" &&
        askedRow.contextId === CAT_QUOTED,
      `status=${custSupportAfterAsk.status} row=${JSON.stringify(askedRow)}`
    );

    const adminInbox = await http<{
      items: { id: string; message: string; contextKind: string | null; contextId: string | null }[];
    }>("GET", "/api/support/messages?scope=admin", adminToken);
    const inboxRow = (adminInbox.json?.data?.items ?? []).find((m) => m.id === askData.id);
    check(
      "A3 API admin inbox: support message visible with CATERING_QUOTE context",
      adminInbox.status === 200 &&
        !!inboxRow &&
        inboxRow.message === QUESTION &&
        inboxRow.contextKind === "CATERING_QUOTE" &&
        inboxRow.contextId === CAT_QUOTED,
      `status=${adminInbox.status} row=${JSON.stringify(inboxRow)}`
    );

    stubCaptures.length = 0;
    const replyRes = await supportReply(askData.id as string, REPLY, adminToken);
    const replyData = (replyRes.json?.data ?? {}) as {
      id?: string;
      status?: string;
      reply?: string | null;
      repliedAt?: string | null;
      whatsappDelivered?: boolean;
    };
    check(
      "A3 API reply: admin reply saved ANSWERED + notified customer on WhatsApp",
      replyRes.status === 200 &&
        replyData.id === askData.id &&
        replyData.status === "ANSWERED" &&
        replyData.reply === REPLY &&
        !!replyData.repliedAt &&
        replyData.whatsappDelivered === true,
      `status=${replyRes.status} data=${JSON.stringify(replyData)} error=${replyRes.json?.error ?? ""}`
    );
    const replySend = stubSendsTo(SW_PHONE).find((c) => (c.text ?? "").includes(REPLY));
    check(
      "A3 notify reply: SW customer receives team reply copy",
      !!replySend &&
        (replySend.text ?? "").includes("Timu ya Monana imejibu ujumbe wako") &&
        (replySend.text ?? "").includes(REPLY),
      `captures=${stubCaptures.length} text=${replySend?.text ?? "<none>"}`
    );

    const custSupportAfterReply = await http<
      { id: string; message: string; reply: string | null; status: string; contextKind: string | null; contextId: string | null }[]
    >("GET", "/api/support/messages", swToken);
    const repliedRow = (custSupportAfterReply.json?.data ?? []).find(
      (m) => m.id === askData.id
    );
    check(
      "A3 API customer messages: reply now returned for the request",
      custSupportAfterReply.status === 200 &&
        !!repliedRow &&
        repliedRow.status === "ANSWERED" &&
        repliedRow.reply === REPLY,
      `status=${custSupportAfterReply.status} row=${JSON.stringify(repliedRow)}`
    );
    const adminAnswered = await http<{ items: { id: string; status: string; reply: string | null }[] }>(
      "GET",
      "/api/support/messages?scope=admin&status=ANSWERED",
      adminToken
    );
    check(
      "A3 API admin inbox: ANSWERED filter returns replied message",
      adminAnswered.status === 200 &&
        (adminAnswered.json?.data?.items ?? []).some(
          (m) => m.id === askData.id && m.reply === REPLY
        ),
      `status=${adminAnswered.status}`
    );

    const adminMessagesSrc = readFileSync(
      path.join(REPO, "apps/web/app/(admin)/admin/messages/page.tsx"),
      "utf8"
    );
    check(
      "A3 source customer: quote card wires Pay + Ask + Cancel and CATERING_QUOTE support message",
      custCatSrc.includes('data-testid="catering-pay"') &&
        custCatSrc.includes('data-testid="catering-ask-before-pay"') &&
        custCatSrc.includes('data-testid="catering-ask-form"') &&
        custCatSrc.includes('data-testid="catering-ask-input"') &&
        custCatSrc.includes('data-testid="catering-support-thread"') &&
        custCatSrc.includes('data-testid="catering-support-reply"') &&
        custCatSrc.includes('contextKind: "CATERING_QUOTE"') &&
        custCatSrc.includes("contextId: id") &&
        custCatSrc.includes('row.status === "QUOTED"') &&
        custCatSrc.includes("isQuoted && canPay") &&
        custCatSrc.includes('t("cateringPayNow")') &&
        custCatSrc.includes('t("cateringAskBeforePay")') &&
        custCatSrc.includes('t("cateringCancelRequest")')
    );
    check(
      "A3 source admin messages: context label + /admin/catering link for CATERING_QUOTE",
      adminMessagesSrc.includes('row.contextKind === "CATERING_QUOTE"') &&
        adminMessagesSrc.includes('href: "/admin/catering"') &&
        adminMessagesSrc.includes('data-testid="message-context-label"') &&
        adminMessagesSrc.includes('data-testid="message-context-link"') &&
        adminMessagesSrc.includes('data-testid="message-context-detail"') &&
        adminMessagesSrc.includes('t("messagesContextCateringQuote")')
    );
    check(
      "A3 notifications source: catering quote adds SW+EN support hint",
      notifSrc.includes(
        "Una maswali? Jibu ujumbe huu au tumia ukurasa wa support."
      ) &&
        notifSrc.includes("Questions? Reply to this message or use the support page.")
    );
    check(
      "A3 i18n: EN+SW twins for ask-before-pay, cancel request and quote breakdown",
      /cateringAskBeforePay:\s*\{\s*en:\s*"Ask anything before pay",\s*sw:\s*"Uliza swali kabla ya kulipa"\s*\}/.test(
        webI18nSrc
      ) &&
        /cateringCancelRequest:\s*\{\s*en:\s*"Cancel request",\s*sw:\s*"Ghairi ombi"\s*\}/.test(
          webI18nSrc
        ) &&
        /cateringPayNow:\s*\{\s*en:\s*"Pay",\s*sw:\s*"Lipa"\s*\}/.test(webI18nSrc) &&
        /quoteBreakdownItems:\s*\{\s*en:\s*"Items",\s*sw:\s*"Bidhaa"\s*\}/.test(webI18nSrc) &&
        /messagesContextCateringQuote:\s*\{\s*en:\s*"Catering quote",\s*sw:\s*"Nukuu ya catering"\s*\}/.test(
          adminI18nSrc
        )
    );
    const messagesChunks = containerGrepFiles(["message-context-label"]).filter((f) =>
      f.includes("admin/messages/page")
    );
    const messagesChunkCheck = messagesChunks.length
      ? chunkContainsAll(messagesChunks, [
          "message-context-label",
          "message-context-link",
          "message-context-detail",
        ])
      : { ok: false, missing: ["message-context-label"] };
    check(
      "A3 bundle: built admin messages chunk contains context label/link/detail markers",
      messagesChunkCheck.ok,
      `missing=${messagesChunkCheck.missing.join(",")}`
    );

    // ══════════════════════════════════════════════════════════════
    console.log("\n== A4 — admin hard delete of terminal catering requests ==\n");
    // ══════════════════════════════════════════════════════════════
    const hdNonAdmin = await http<unknown>(
      "POST",
      `/api/catering/requests/${CAT_HD_REJECTED}/delete`,
      swToken,
      {}
    );
    check(
      "A4 API: customer cannot hard-delete a catering request (403)",
      hdNonAdmin.status === 403,
      `status=${hdNonAdmin.status} error=${hdNonAdmin.json?.error ?? ""}`
    );
    const hdOpen = await http<unknown>(
      "POST",
      `/api/catering/requests/${CAT_HD_OPEN}/delete`,
      adminToken,
      {}
    );
    const openStillThere = psqlScalar(
      `SELECT count(*) FROM "CateringRequest" WHERE id = '${CAT_HD_OPEN}';`
    );
    check(
      "A4 API: non-terminal request cannot be hard-deleted (400, row kept)",
      hdOpen.status === 400 && openStillThere === "1",
      `status=${hdOpen.status} error=${hdOpen.json?.error ?? ""} count=${openStillThere}`
    );
    const hdMissing = await http<unknown>(
      "POST",
      `/api/catering/requests/testce_does_not_exist/delete`,
      adminToken,
      {}
    );
    check(
      "A4 API: deleting missing request returns an error (400)",
      hdMissing.status === 400,
      `status=${hdMissing.status} error=${hdMissing.json?.error ?? ""}`
    );

    const hdRejected = await http<{ deleted?: boolean; id?: string }>(
      "POST",
      `/api/catering/requests/${CAT_HD_REJECTED}/delete`,
      adminToken,
      {}
    );
    const hdRejectedGone = psqlScalar(
      `SELECT count(*) FROM "CateringRequest" WHERE id = '${CAT_HD_REJECTED}';`
    );
    const supportAfterHd = psqlScalar(
      `SELECT count(*) FROM "SupportMessage" WHERE id = '${SUPPORT_HD}';`
    );
    check(
      "A4 API: admin hard-deletes a REJECTED request; row gone; linked SupportMessage intact",
      hdRejected.status === 200 &&
        hdRejected.json?.data?.deleted === true &&
        hdRejected.json?.data?.id === CAT_HD_REJECTED &&
        hdRejectedGone === "0" &&
        supportAfterHd === "1",
      `status=${hdRejected.status} data=${JSON.stringify(hdRejected.json?.data)} row=${hdRejectedGone} support=${supportAfterHd}`
    );
    const detailAfterHd = await http<unknown>(
      "GET",
      `/api/catering/requests/${CAT_HD_REJECTED}`,
      adminToken
    );
    check(
      "A4 API: GET detail after hard delete returns 404",
      detailAfterHd.status === 404,
      `status=${detailAfterHd.status}`
    );

    const hdCancelled = await http<{ deleted?: boolean; id?: string }>(
      "POST",
      `/api/catering/requests/${CAT_HD_CANCELLED}/delete`,
      adminToken,
      {}
    );
    const hdCancelledGone = psqlScalar(
      `SELECT count(*) FROM "CateringRequest" WHERE id = '${CAT_HD_CANCELLED}';`
    );
    const hdOrderKept = psqlScalar(`SELECT count(*) FROM "Order" WHERE id = '${ORD_HD}';`);
    check(
      "A4 API: admin hard-deletes a CANCELLED request; linked Order remains without crash",
      hdCancelled.status === 200 &&
        hdCancelled.json?.data?.deleted === true &&
        hdCancelledGone === "0" &&
        hdOrderKept === "1",
      `status=${hdCancelled.status} row=${hdCancelledGone} order=${hdOrderKept}`
    );

    const deleteRouteSrc = readFileSync(
      path.join(REPO, "apps/web/app/api/catering/requests/[id]/delete/route.ts"),
      "utf8"
    );
    check(
      "A4 source: admin-only delete endpoint calls deleteCateringRequest",
      deleteRouteSrc.includes("requireAdmin(req)") &&
        deleteRouteSrc.includes("deleteCateringRequest(id)")
    );
    check(
      "A4 source: service allows hard delete only for REJECTED/CANCELLED",
      catSvcSrc.includes("export async function deleteCateringRequest") &&
        /existing\.status !== "REJECTED" && existing\.status !== "CANCELLED"/.test(catSvcSrc) &&
        catSvcSrc.includes("prisma.cateringRequest.delete")
    );
    check(
      "A4 UI source: admin page hard delete uses window.confirm + POST /delete + terminal only",
      adminCatSrc.includes('data-testid="catering-hard-delete"') &&
        adminCatSrc.includes("window.confirm") &&
        adminCatSrc.includes("/delete") &&
        /const terminal = row\.status === "REJECTED" \|\| row\.status === "CANCELLED"/.test(
          adminCatSrc
        )
    );
    check(
      "A4 i18n: EN+SW twins for delete button and Futa kabisa confirmation",
      /cateringDeletePermanently:\s*\{\s*en:\s*"Delete permanently",\s*sw:\s*"Futa kabisa"\s*\}/.test(
        adminI18nSrc
      ) &&
        /cateringDeleteConfirm:\s*\{\s*en:\s*"Delete permanently\? This cannot be undone\.",\s*sw:\s*"Futa kabisa\? Hii haiwezi kurudishwa\.",?\s*\}/.test(
          adminI18nSrc
        )
    );

    // ══════════════════════════════════════════════════════════════
    console.log("\n== E1 — emergency/special order itemized quote (Bidhaa/Ziada/Usafiri/Jumla) ==\n");
    // ══════════════════════════════════════════════════════════════
    const invalidCases: { name: string; body: unknown; status: number }[] = [
      { name: "missing itemsCost/quotedPrice", body: {}, status: 422 },
      { name: "negative itemsCost", body: { itemsCost: -100 }, status: 422 },
      { name: "negative surcharge", body: { itemsCost: 10000, surcharge: -1 }, status: 422 },
      {
        name: "negative deliveryFee",
        body: { itemsCost: 10000, surcharge: 0, deliveryFee: -500 },
        status: 422,
      },
      {
        name: "all-zero total",
        body: { itemsCost: 0, surcharge: 0, deliveryFee: 0 },
        status: 400,
      },
    ];
    for (const c of invalidCases) {
      const r = await http<unknown>(
        "POST",
        `/api/restaurant/social-orders/${SOCIAL_DEFAULTS}/send-quote`,
        adminToken,
        c.body
      );
      check(
        `E1 validation: ${c.name} rejected (${c.status})`,
        r.status === c.status,
        `status=${r.status} error=${r.json?.error ?? ""}`
      );
    }
    const defaultsPre = pgJson<{ status: string; quotedPrice: number | null; itemsCost: number | null }>(
      `SELECT json_build_object('status', status, 'quotedPrice', "quotedPrice", 'itemsCost', "itemsCost")::text FROM "RestaurantCustomOrder" WHERE id = '${SOCIAL_DEFAULTS}';`
    );
    check(
      "E1 DB: invalid quote attempts leave order PENDING with null amounts",
      defaultsPre.status === "PENDING" &&
        defaultsPre.quotedPrice === null &&
        defaultsPre.itemsCost === null,
      JSON.stringify(defaultsPre)
    );

    // Itemized SW quote: total = 25000 + 5000 + 3000 = 33000
    stubCaptures.length = 0;
    stubMode = "ok";
    const swQuote = await socialSendQuote(SOCIAL_SW, {
      itemsCost: 25000,
      surcharge: 5000,
      deliveryFee: 3000,
      adminNote: "TEST quote note",
    });
    const swQuoteData = (swQuote.json?.data ?? {}) as {
      status?: string;
      quotedPrice?: string | number;
      itemsCost?: string | number | null;
      surcharge?: string | number | null;
      deliveryFee?: string | number | null;
      orderId?: string;
      payPath?: string;
      adminNote?: string | null;
    };
    const swOrderId = swQuoteData.orderId ?? "";
    check(
      "E1 API itemized: total = itemsCost + surcharge + deliveryFee (25000+5000+3000=33000)",
      swQuote.status === 200 &&
        swQuoteData.status === "QUOTED" &&
        Number(swQuoteData.quotedPrice) === 33000 &&
        Number(swQuoteData.itemsCost) === 25000 &&
        Number(swQuoteData.surcharge) === 5000 &&
        Number(swQuoteData.deliveryFee) === 3000 &&
        swQuoteData.adminNote === "TEST quote note" &&
        !!swOrderId &&
        (swQuoteData.payPath ?? "").startsWith("/pay/"),
      `status=${swQuote.status} data=${JSON.stringify(swQuoteData)} error=${swQuote.json?.error ?? ""}`
    );
    const socialSwDb = pgJson<{
      status: string;
      quotedPrice: number;
      itemsCost: number;
      surcharge: number;
      deliveryFee: number;
      adminNote: string | null;
      orderId: string | null;
    }>(
      `SELECT json_build_object('status', status, 'quotedPrice', "quotedPrice", 'itemsCost', "itemsCost", 'surcharge', surcharge, 'deliveryFee', "deliveryFee", 'adminNote', "adminNote", 'orderId', "orderId")::text FROM "RestaurantCustomOrder" WHERE id = '${SOCIAL_SW}';`
    );
    check(
      "E1 DB: RestaurantCustomOrder stores itemized fields + adminNote + orderId",
      socialSwDb.status === "QUOTED" &&
        socialSwDb.quotedPrice === 33000 &&
        socialSwDb.itemsCost === 25000 &&
        socialSwDb.surcharge === 5000 &&
        socialSwDb.deliveryFee === 3000 &&
        socialSwDb.adminNote === "TEST quote note" &&
        socialSwDb.orderId === swOrderId,
      JSON.stringify(socialSwDb)
    );
    const orderSwDb = pgJson<{
      module: string;
      status: string;
      subtotal: number;
      deliveryFee: number;
      total: number;
      paymentTiming: string;
    }>(
      `SELECT json_build_object('module', module, 'status', status, 'subtotal', subtotal, 'deliveryFee', "deliveryFee", 'total', total, 'paymentTiming', "paymentTiming")::text FROM "Order" WHERE id = '${swOrderId}';`
    );
    check(
      "E1 DB: linked Order carries subtotal=itemsCost, deliveryFee, total (25000/3000/33000)",
      orderSwDb.module === "RESTAURANT" &&
        orderSwDb.status === "PENDING" &&
        orderSwDb.paymentTiming === "PAY_NOW" &&
        orderSwDb.subtotal === 25000 &&
        orderSwDb.deliveryFee === 3000 &&
        orderSwDb.total === 33000,
      JSON.stringify(orderSwDb)
    );
    const swNoteOk = psqlScalar(
      `SELECT (note LIKE '%Special Orders: ${SOCIAL_SW_DISH}%' AND note LIKE '%Bidhaa: TZS 25,000%' AND note LIKE '%Ziada: TZS 5,000%' AND note LIKE '%Usafiri: TZS 3,000%' AND note LIKE '%Jumla: TZS 33,000%')::text FROM "Order" WHERE id = '${swOrderId}';`
    );
    check(
      "E1 DB: Order note contains Special Orders + Bidhaa/Ziada/Usafiri/Jumla lines",
      swNoteOk === "true",
      `swNoteOk=${swNoteOk}`
    );
    const swItems = pgJson<{ name: string; price: number; quantity: number }[]>(
      `SELECT json_agg(json_build_object('name', name, 'price', price, 'quantity', quantity))::text FROM "OrderItem" WHERE "orderId" = '${swOrderId}';`
    );
    const swPay = pgJson<{ amount: number; status: string }>(
      `SELECT json_build_object('amount', amount, 'status', status)::text FROM "Payment" WHERE "orderId" = '${swOrderId}' LIMIT 1;`
    );
    check(
      "E1 DB: Order item price = itemsCost and Payment amount = total",
      swItems.length === 1 &&
        swItems[0].name === SOCIAL_SW_DISH &&
        swItems[0].price === 25000 &&
        swItems[0].quantity === 1 &&
        swPay.amount === 33000 &&
        swPay.status === "PENDING",
      `items=${JSON.stringify(swItems)} pay=${JSON.stringify(swPay)}`
    );
    const swQuoteSend = await waitStubSend(
      (c) => c.phone === SW_PHONE && (c.text ?? "").includes(SOCIAL_SW_DISH),
      "SW emergency quote WhatsApp message"
    );
    check(
      "E1 WhatsApp SW quote: shows Bidhaa/Ziada/Usafiri/Jumla breakdown + pay URL",
      (swQuoteSend.text ?? "").includes("Special Orders") &&
        (swQuoteSend.text ?? "").includes(SOCIAL_SW_DISH) &&
        (swQuoteSend.text ?? "").includes("Bidhaa: TZS 25,000") &&
        (swQuoteSend.text ?? "").includes("Ziada: TZS 5,000") &&
        (swQuoteSend.text ?? "").includes("Usafiri: TZS 3,000") &&
        (swQuoteSend.text ?? "").includes("Jumla: *TZS 33,000*") &&
        (swQuoteSend.text ?? "").includes(`/pay/${swOrderId}`),
      `text=${swQuoteSend.text ?? "<none>"}`
    );

    // Itemized EN quote: 20000 + 2500 + 1500 = 24000
    stubCaptures.length = 0;
    const enQuote = await socialSendQuote(SOCIAL_EN, {
      itemsCost: 20000,
      surcharge: 2500,
      deliveryFee: 1500,
    });
    const enQuoteData = (enQuote.json?.data ?? {}) as {
      quotedPrice?: string | number;
      itemsCost?: string | number | null;
      surcharge?: string | number | null;
      deliveryFee?: string | number | null;
      orderId?: string;
    };
    const enOrderId = enQuoteData.orderId ?? "";
    const orderEnDb = pgJson<{
      subtotal: number;
      deliveryFee: number;
      total: number;
    }>(
      `SELECT json_build_object('subtotal', subtotal, 'deliveryFee', "deliveryFee", 'total', total)::text FROM "Order" WHERE id = '${enOrderId}';`
    );
    check(
      "E1 API/DB EN itemized: total 24000 and Order subtotal/delivery/total match",
      enQuote.status === 200 &&
        Number(enQuoteData.quotedPrice) === 24000 &&
        Number(enQuoteData.itemsCost) === 20000 &&
        Number(enQuoteData.surcharge) === 2500 &&
        Number(enQuoteData.deliveryFee) === 1500 &&
        orderEnDb.subtotal === 20000 &&
        orderEnDb.deliveryFee === 1500 &&
        orderEnDb.total === 24000,
      `status=${enQuote.status} data=${JSON.stringify(enQuoteData)} order=${JSON.stringify(orderEnDb)} error=${enQuote.json?.error ?? ""}`
    );
    const enQuoteSend = await waitStubSend(
      (c) => c.phone === EN_PHONE && (c.text ?? "").includes(SOCIAL_EN_DISH),
      "EN emergency quote WhatsApp message"
    );
    check(
      "E1 WhatsApp EN quote: shows Items/Surcharge/Delivery/Total breakdown",
      (enQuoteSend.text ?? "").includes("Items: TZS 20,000") &&
        (enQuoteSend.text ?? "").includes("Surcharge: TZS 2,500") &&
        (enQuoteSend.text ?? "").includes("Delivery: TZS 1,500") &&
        (enQuoteSend.text ?? "").includes("Total: *TZS 24,000*"),
      `text=${enQuoteSend.text ?? "<none>"}`
    );

    // Minimal itemized quote: only itemsCost provided, others default 0.
    stubCaptures.length = 0;
    const defQuote = await socialSendQuote(SOCIAL_DEFAULTS, { itemsCost: 12000 });
    const defQuoteData = (defQuote.json?.data ?? {}) as {
      quotedPrice?: string | number;
      itemsCost?: string | number | null;
      surcharge?: string | number | null;
      deliveryFee?: string | number | null;
      orderId?: string;
    };
    const defOrderId = defQuoteData.orderId ?? "";
    const defSocialDb = pgJson<{
      quotedPrice: number;
      itemsCost: number;
      surcharge: number;
      deliveryFee: number;
    }>(
      `SELECT json_build_object('quotedPrice', "quotedPrice", 'itemsCost', "itemsCost", 'surcharge', surcharge, 'deliveryFee', "deliveryFee")::text FROM "RestaurantCustomOrder" WHERE id = '${SOCIAL_DEFAULTS}';`
    );
    const defNoteOk = psqlScalar(
      `SELECT (note LIKE '%Bidhaa: TZS 12,000%' AND note LIKE '%Ziada: TZS 0%' AND note LIKE '%Usafiri: TZS 0%' AND note LIKE '%Jumla: TZS 12,000%')::text FROM "Order" WHERE id = '${defOrderId}';`
    );
    check(
      "E1 API defaults: only itemsCost required; surcharge/deliveryFee default to 0",
      defQuote.status === 200 &&
        Number(defQuoteData.quotedPrice) === 12000 &&
        Number(defQuoteData.itemsCost) === 12000 &&
        Number(defQuoteData.surcharge) === 0 &&
        Number(defQuoteData.deliveryFee) === 0 &&
        defSocialDb.surcharge === 0 &&
        defSocialDb.deliveryFee === 0 &&
        defNoteOk === "true",
      `status=${defQuote.status} data=${JSON.stringify(defQuoteData)} db=${JSON.stringify(defSocialDb)} noteOk=${defNoteOk} error=${defQuote.json?.error ?? ""}`
    );

    // Legacy single-amount quote preserved.
    stubCaptures.length = 0;
    const legacyQuote = await socialSendQuote(SOCIAL_LEGACY, { quotedPrice: 18500 });
    const legacyQuoteData = (legacyQuote.json?.data ?? {}) as {
      quotedPrice?: string | number;
      itemsCost?: string | number | null;
      surcharge?: string | number | null;
      deliveryFee?: string | number | null;
      orderId?: string;
    };
    const legacyOrderId = legacyQuoteData.orderId ?? "";
    const legacySocialDb = pgJson<{
      status: string;
      quotedPrice: number;
      itemsCost: number | null;
      surcharge: number | null;
      deliveryFee: number | null;
    }>(
      `SELECT json_build_object('status', status, 'quotedPrice', "quotedPrice", 'itemsCost', "itemsCost", 'surcharge', surcharge, 'deliveryFee', "deliveryFee")::text FROM "RestaurantCustomOrder" WHERE id = '${SOCIAL_LEGACY}';`
    );
    const legacyOrderDb = pgJson<{ subtotal: number; deliveryFee: number; total: number }>(
      `SELECT json_build_object('subtotal', subtotal, 'deliveryFee', "deliveryFee", 'total', total)::text FROM "Order" WHERE id = '${legacyOrderId}';`
    );
    const legacyNoteOk = psqlScalar(
      `SELECT (note LIKE '%Special Orders: ${SOCIAL_LEGACY_DISH}%' AND note NOT LIKE '%Bidhaa:%')::text FROM "Order" WHERE id = '${legacyOrderId}';`
    );
    check(
      "E1 legacy: quotedPrice-only quote keeps old behavior + null itemized columns",
      legacyQuote.status === 200 &&
        Number(legacyQuoteData.quotedPrice) === 18500 &&
        legacyQuoteData.itemsCost == null &&
        legacyQuoteData.surcharge == null &&
        legacyQuoteData.deliveryFee == null &&
        legacySocialDb.status === "QUOTED" &&
        legacySocialDb.quotedPrice === 18500 &&
        legacySocialDb.itemsCost === null &&
        legacySocialDb.surcharge === null &&
        legacySocialDb.deliveryFee === null &&
        legacyOrderDb.subtotal === 18500 &&
        legacyOrderDb.deliveryFee === 0 &&
        legacyOrderDb.total === 18500 &&
        legacyNoteOk === "true",
      `status=${legacyQuote.status} data=${JSON.stringify(legacyQuoteData)} social=${JSON.stringify(legacySocialDb)} order=${JSON.stringify(legacyOrderDb)} noteOk=${legacyNoteOk} error=${legacyQuote.json?.error ?? ""}`
    );
    const legacySend = await waitStubSend(
      (c) => c.phone === SW_PHONE && (c.text ?? "").includes(SOCIAL_LEGACY_DISH),
      "legacy quote WhatsApp message"
    );
    check(
      "E1 WhatsApp legacy: single-price message without breakdown lines",
      (legacySend.text ?? "").includes("itagharimu *TZS 18,500*") &&
        !(legacySend.text ?? "").includes("Bidhaa:") &&
        !(legacySend.text ?? "").includes("Ziada:"),
      `text=${legacySend.text ?? "<none>"}`
    );

    // Customer APIs + order detail API.
    const socialCustList = await http<{
      items: {
        id: string;
        status: string;
        quotedPrice: string | number | null;
        itemsCost: string | number | null;
        surcharge: string | number | null;
        deliveryFee: string | number | null;
        orderId: string | null;
      }[];
    }>("GET", `/api/restaurant/social-orders?userId=${SW_ID}`, swToken);
    const socialSwRow = (socialCustList.json?.data?.items ?? []).find((r) => r.id === SOCIAL_SW);
    const socialLegacyRow = (socialCustList.json?.data?.items ?? []).find(
      (r) => r.id === SOCIAL_LEGACY
    );
    check(
      "E1 API customer list: returns itemized amounts for new quote and null for legacy",
      socialCustList.status === 200 &&
        !!socialSwRow &&
        Number(socialSwRow.quotedPrice) === 33000 &&
        Number(socialSwRow.itemsCost) === 25000 &&
        Number(socialSwRow.surcharge) === 5000 &&
        Number(socialSwRow.deliveryFee) === 3000 &&
        !!socialLegacyRow &&
        Number(socialLegacyRow.quotedPrice) === 18500 &&
        socialLegacyRow.itemsCost == null,
      `sw=${JSON.stringify(socialSwRow)} legacy=${JSON.stringify(socialLegacyRow)}`
    );
    const socialDetail = await http<{
      id: string;
      itemsCost: string | number | null;
      surcharge: string | number | null;
      deliveryFee: string | number | null;
    }>("GET", `/api/restaurant/social-orders/${SOCIAL_SW}`, swToken);
    check(
      "E1 API customer detail: GET /api/restaurant/social-orders/:id includes breakdown",
      socialDetail.status === 200 &&
        Number(socialDetail.json?.data?.itemsCost) === 25000 &&
        Number(socialDetail.json?.data?.surcharge) === 5000 &&
        Number(socialDetail.json?.data?.deliveryFee) === 3000,
      `status=${socialDetail.status} data=${JSON.stringify(socialDetail.json?.data)}`
    );
    const orderDetailApi = await http<{
      id: string;
      subtotal: string | number;
      deliveryFee: string | number;
      total: string | number;
      note: string | null;
    }>("GET", `/api/orders/${swOrderId}`, swToken);
    check(
      "E1 API order detail: GET /api/orders/:id returns subtotal/deliveryFee/total + breakdown note",
      orderDetailApi.status === 200 &&
        Number(orderDetailApi.json?.data?.subtotal) === 25000 &&
        Number(orderDetailApi.json?.data?.deliveryFee) === 3000 &&
        Number(orderDetailApi.json?.data?.total) === 33000 &&
        (orderDetailApi.json?.data?.note ?? "").includes("Special Orders:") &&
        (orderDetailApi.json?.data?.note ?? "").includes("Bidhaa: TZS 25,000") &&
        (orderDetailApi.json?.data?.note ?? "").includes("Jumla: TZS 33,000"),
      `status=${orderDetailApi.status} subtotal=${orderDetailApi.json?.data?.subtotal} delivery=${orderDetailApi.json?.data?.deliveryFee} total=${orderDetailApi.json?.data?.total}`
    );

    const migrationE1Src = readFileSync(
      path.join(REPO, "prisma/migrations/20261215120000_emergency_order_quote/migration.sql"),
      "utf8"
    );
    const customOrdersSrc = readFileSync(
      path.join(REPO, "services/restaurant/custom-orders.ts"),
      "utf8"
    );
    const socialRouteSrc = readFileSync(
      path.join(REPO, "apps/web/app/api/restaurant/social-orders/[id]/send-quote/route.ts"),
      "utf8"
    );
    const adminSocialSrc = readFileSync(
      path.join(REPO, "apps/web/app/(admin)/admin/restaurant/social-orders/page.tsx"),
      "utf8"
    );
    const customReqViewSrc = readFileSync(
      path.join(REPO, "apps/web/components/customer/CustomOrderRequestsView.tsx"),
      "utf8"
    );
    const orderDetailViewSrc = readFileSync(
      path.join(REPO, "apps/web/components/customer/OrderDetailView.tsx"),
      "utf8"
    );
    const schemasSrc = readFileSync(path.join(REPO, "packages/types/schemas.ts"), "utf8");

    check(
      "E1 schema+migration: itemized quote columns added to RestaurantCustomOrder",
      schemaSrc.includes("itemsCost            Decimal?") &&
        schemaSrc.includes("surcharge            Decimal?") &&
        schemaSrc.includes("deliveryFee          Decimal?") &&
        /ADD COLUMN IF NOT EXISTS "itemsCost"/.test(migrationE1Src) &&
        /ADD COLUMN IF NOT EXISTS "surcharge"/.test(migrationE1Src) &&
        /ADD COLUMN IF NOT EXISTS "deliveryFee"/.test(migrationE1Src)
    );
    check(
      "E1 schema validation: itemsCost required OR legacy quotedPrice; all amounts >= 0",
      schemasSrc.includes("export const sendSocialOrderQuoteSchema") &&
        schemasSrc.includes('itemsCost: z.coerce.number().nonnegative("Bidhaa haiwezi kuwa chini ya 0")') &&
        schemasSrc.includes('surcharge: z.coerce.number().nonnegative("Ziada haiwezi kuwa chini ya 0")') &&
        schemasSrc.includes('deliveryFee: z.coerce.number().nonnegative("Usafiri hauwezi kuwa chini ya 0")') &&
        schemasSrc.includes("v.itemsCost !== undefined || v.quotedPrice !== undefined")
    );
    check(
      "E1 service source: total = sum + Order subtotal/deliveryFee + legacy path preserved",
      customOrdersSrc.includes("const total = roundedItems + roundedSurcharge + roundedDelivery") &&
        customOrdersSrc.includes("const orderSubtotal = breakdown ? breakdown.itemsCost : price") &&
        customOrdersSrc.includes("const orderDeliveryFee = breakdown ? breakdown.deliveryFee : 0") &&
        customOrdersSrc.includes("itemsCost: breakdown ? breakdown.itemsCost : null") &&
        customOrdersSrc.includes("Bidhaa: ${formatTZS(breakdown.itemsCost)}") &&
        customOrdersSrc.includes("Ziada: ${formatTZS(breakdown.surcharge)}") &&
        customOrdersSrc.includes("Usafiri: ${formatTZS(breakdown.deliveryFee)}") &&
        customOrdersSrc.includes("Jumla: ${formatTZS(breakdown.total)}")
    );
    check(
      "E1 route source: send-quote computes total from itemized fields and notifies with breakdown",
      socialRouteSrc.includes("if (input.itemsCost !== undefined)") &&
        socialRouteSrc.includes("quotedPrice = itemsCost + surcharge + deliveryFee") &&
        socialRouteSrc.includes("itemsCost: result.itemsCost") &&
        socialRouteSrc.includes("surcharge: result.surcharge") &&
        socialRouteSrc.includes("deliveryFee: result.deliveryFee")
    );
    check(
      "E1 notifications source: SW Bidhaa/Ziada/Usafiri/Jumla + EN Items/Surcharge/Delivery/Total",
      notifSrc.includes("Bidhaa: ${formatTZS(Number(params.itemsCost))}") &&
        notifSrc.includes("Ziada: ${formatTZS(Number(params.surcharge ?? 0))}") &&
        notifSrc.includes("Usafiri: ${formatTZS(Number(params.deliveryFee ?? 0))}") &&
        notifSrc.includes("Jumla: *${amount}*") &&
        notifSrc.includes("Items: ${formatTZS(Number(params.itemsCost))}") &&
        notifSrc.includes("Surcharge: ${formatTZS(Number(params.surcharge ?? 0))}") &&
        notifSrc.includes("Delivery: ${formatTZS(Number(params.deliveryFee ?? 0))}") &&
        notifSrc.includes("Total: *${amount}*")
    );
    check(
      "E1 UI source: admin quote inputs, customer breakdown, order detail breakdown",
      adminSocialSrc.includes('data-testid="social-order-items-cost"') &&
        adminSocialSrc.includes('data-testid="social-order-surcharge"') &&
        adminSocialSrc.includes('data-testid="social-order-delivery-fee"') &&
        adminSocialSrc.includes('data-testid="social-order-admin-note"') &&
        adminSocialSrc.includes('data-testid="social-order-quote-total"') &&
        customReqViewSrc.includes('data-testid="custom-order-quote-breakdown"') &&
        orderDetailViewSrc.includes("order-emergency-breakdown") &&
        orderDetailViewSrc.includes('data-testid="order-breakdown-items"') &&
        orderDetailViewSrc.includes('data-testid="order-breakdown-surcharge"') &&
        orderDetailViewSrc.includes('data-testid="order-breakdown-delivery"') &&
        orderDetailViewSrc.includes('data-testid="order-breakdown-total"')
    );
    check(
      "E1 i18n: EN+SW twins for quote breakdown and admin quote inputs",
      /quoteBreakdownItems:\s*\{\s*en:\s*"Items",\s*sw:\s*"Bidhaa"\s*\}/.test(webI18nSrc) &&
        /quoteBreakdownSurcharge:\s*\{\s*en:\s*"Surcharge",\s*sw:\s*"Ziada"\s*\}/.test(
          webI18nSrc
        ) &&
        /quoteBreakdownDelivery:\s*\{\s*en:\s*"Delivery",\s*sw:\s*"Usafiri"\s*\}/.test(
          webI18nSrc
        ) &&
        /quoteBreakdownTotal:\s*\{\s*en:\s*"Total",\s*sw:\s*"Jumla"\s*\}/.test(webI18nSrc) &&
        /socialOrderQuoteItemsCost:\s*\{\s*en:\s*"Items \(Bidhaa\)",\s*sw:\s*"Bidhaa"\s*\}/.test(
          adminI18nSrc
        ) &&
        /socialOrderQuoteSurcharge:\s*\{\s*en:\s*"Surcharge \(Ziada\)",\s*sw:\s*"Ziada"\s*\}/.test(
          adminI18nSrc
        ) &&
        /socialOrderQuoteDeliveryFee:\s*\{\s*en:\s*"Delivery \(Usafiri\)",\s*sw:\s*"Usafiri"\s*\}/.test(
          adminI18nSrc
        )
    );
    const adminSocialChunks = containerGrepFiles(["social-order-items-cost"]).filter((f) =>
      f.includes("admin/restaurant/social-orders/page")
    );
    const adminSocialChunkCheck = adminSocialChunks.length
      ? chunkContainsAll(adminSocialChunks, [
          "social-order-items-cost",
          "social-order-surcharge",
          "social-order-delivery-fee",
          "social-order-admin-note",
          "social-order-quote-total",
        ])
      : { ok: false, missing: ["social-order-items-cost"] };
    check(
      "E1 bundle: built admin social-orders chunk contains itemized quote inputs/total",
      adminSocialChunkCheck.ok,
      `missing=${adminSocialChunkCheck.missing.join(",")}`
    );
    const custSocialChunks = containerGrepFiles(["custom-order-quote-breakdown"]).filter((f) =>
      f.includes("social-order/requests/page")
    );
    check(
      "E1 bundle: built customer special-order requests chunk contains quote breakdown",
      custSocialChunks.length > 0,
      `found=${custSocialChunks.join(",")}`
    );
    const orderDetailChunks = containerGrepFiles(["order-emergency-breakdown"]).filter((f) =>
      f.includes("account/orders/[id]/page")
    );
    const orderDetailChunkCheck = orderDetailChunks.length
      ? chunkContainsAll(orderDetailChunks, [
          "order-emergency-breakdown",
          "order-breakdown-items",
          "order-breakdown-surcharge",
          "order-breakdown-delivery",
          "order-breakdown-total",
        ])
      : { ok: false, missing: ["order-emergency-breakdown"] };
    check(
      "E1 bundle: built customer order detail chunk contains emergency breakdown markers",
      orderDetailChunkCheck.ok,
      `missing=${orderDetailChunkCheck.missing.join(",")}`
    );

    // ══════════════════════════════════════════════════════════════
    console.log("\n== LIVE DOM (headless Chrome) — UI verification ==\n");
    // ══════════════════════════════════════════════════════════════
    if (CHROME_PATH) {
      chrome = await launchChrome();
      const adminUser = {
        id: ADMIN_ID,
        name: "TEST Admin CateringEmergency",
        phone: ADMIN_PHONE,
        role: "ADMIN",
      };
      const swUser = {
        id: SW_ID,
        name: "TEST Customer CE SW",
        phone: SW_PHONE,
        role: "CUSTOMER",
      };

      // ---- A1 DOM: admin reject modal requires reason; reason displayed ----
      await setBrowserSession(chrome, adminToken, adminUser, { adminLocale: "sw" });
      await chrome.send("Page.navigate", { url: `${BASE}/admin/catering` });
      await waitForDom(
        chrome,
        `!!document.querySelector('tr[data-request-id="${CAT_REJECT_PENDING}"]') && !!document.querySelector('tr[data-request-id="${CAT_REJECT_SW}"]') && !!document.querySelector('tr[data-request-id="${CAT_CANCEL_API}"]')`
      );
      await chrome.evaluate(`(() => {
        const row = document.querySelector('tr[data-request-id="${CAT_REJECT_PENDING}"]');
        const btn = row.querySelector('[data-testid="catering-reject"]');
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
      await waitForDom(chrome, `!!document.querySelector('[data-testid="catering-reject-modal"]')`);
      const rejectModalDom = await chrome.evaluate<{
        hasTextarea: boolean;
        hasConfirm: boolean;
        hasCancel: boolean;
        text: string;
      }>(`(() => {
        const modal = document.querySelector('[data-testid="catering-reject-modal"]');
        return {
          hasTextarea: !!modal.querySelector('[data-testid="catering-reject-reason"]'),
          hasConfirm: !!modal.querySelector('[data-testid="catering-reject-confirm"]'),
          hasCancel: !!modal.querySelector('[data-testid="catering-reject-cancel"]'),
          text: modal.innerText,
        };
      })()`);
      check(
        "A1 DOM admin: Reject opens modal with reason textarea + confirm/cancel",
        rejectModalDom.hasTextarea &&
          rejectModalDom.hasConfirm &&
          rejectModalDom.hasCancel &&
          rejectModalDom.text.includes("TEST Customer CE SW"),
        JSON.stringify(rejectModalDom).slice(0, 300)
      );

      await chrome.evaluate(
        `document.querySelector('[data-testid="catering-reject-confirm"]').click(); true`
      );
      const rejectErrText = await waitForDom<string>(
        chrome,
        `(() => {
          const el = document.querySelector('[data-testid="catering-reject-error"]');
          return el ? el.textContent.trim() : "";
        })()`
      );
      const pendingAfterEmptyReject = pgJson<{ status: string; adminNote: string | null }>(
        `SELECT json_build_object('status', status, 'adminNote', "adminNote")::text FROM "CateringRequest" WHERE id = '${CAT_REJECT_PENDING}';`
      );
      check(
        "A1 DOM admin: confirming reject with empty reason shows error and makes no API change",
        /sababu|reason/i.test(rejectErrText) &&
          pendingAfterEmptyReject.status === "PENDING" &&
          pendingAfterEmptyReject.adminNote === null &&
          !!(await chrome.evaluate<boolean>(
            `!!document.querySelector('[data-testid="catering-reject-modal"]')`
          )),
        `error=${rejectErrText} db=${JSON.stringify(pendingAfterEmptyReject)}`
      );

      await chrome.evaluate(
        SET_INPUT_JS('[data-testid="catering-reject-reason"]', "TEST typed reason")
      );
      const typedReason = await chrome.evaluate<string>(
        `document.querySelector('[data-testid="catering-reject-reason"]').value`
      );
      check(
        "A1 DOM admin: rejection reason textarea accepts typed reason",
        typedReason === "TEST typed reason",
        typedReason
      );
      await chrome.evaluate(
        `document.querySelector('[data-testid="catering-reject-cancel"]').click(); true`
      );
      await waitForDom(chrome, `!document.querySelector('[data-testid="catering-reject-modal"]')`);
      const afterCancelModal = psqlScalar(
        `SELECT status || '|' || coalesce("adminNote", '<null>') FROM "CateringRequest" WHERE id = '${CAT_REJECT_PENDING}';`
      );
      check(
        "A1 DOM admin: cancel closes modal without changing request",
        afterCancelModal === "PENDING|<null>",
        afterCancelModal
      );

      const adminReasonDisplays = await waitForDom<{ reject: string; cancel: string }>(
        chrome,
        `(() => {
          const r1 = document.querySelector('tr[data-request-id="${CAT_REJECT_SW}"] [data-testid="catering-reject-reason-display"]');
          const r2 = document.querySelector('tr[data-request-id="${CAT_CANCEL_API}"] [data-testid="catering-cancel-reason-display"]');
          if (!r1 || !r2) return null;
          return { reject: r1.textContent, cancel: r2.textContent };
        })()`
      );
      check(
        "A1 DOM admin: rejected row displays Sababu/Reason with saved adminNote",
        adminReasonDisplays.reject.includes(REJECT_REASON_SW) &&
          /(Sababu|Reason)/.test(adminReasonDisplays.reject),
        adminReasonDisplays.reject
      );
      check(
        "A2 DOM admin: cancelled row displays Sababu ya kufuta/Cancellation reason with saved reason",
        adminReasonDisplays.cancel.includes(CANCEL_REASON_API) &&
          /(Sababu ya kufuta|Cancellation reason)/.test(adminReasonDisplays.cancel),
        adminReasonDisplays.cancel
      );

      // ---- A2/A3 DOM: customer request view ----
      await setBrowserSession(chrome, swToken, swUser, { appLocale: "sw" });
      await chrome.send("Page.navigate", { url: `${BASE}/catering/requests` });
      await waitForDom(
        chrome,
        `!!document.querySelector('[data-request-id="${CAT_QUOTED}"]') && !!document.querySelector('[data-request-id="${CAT_CANCEL_UI}"]') && !!document.querySelector('[data-request-id="${CAT_REJECT_SW}"]')`
      );
      const rejectReasonText = await waitForDom<string>(
        chrome,
        `(() => {
          const el = document.querySelector('[data-request-id="${CAT_REJECT_SW}"] [data-testid="catering-reject-reason"]');
          const txt = el ? el.textContent || "" : "";
          return txt.includes("Sababu:") && txt.includes(${JSON.stringify(REJECT_REASON_SW)}) ? txt : "";
        })()`
      );
      check(
        "A1 DOM customer: rejected card shows Sababu label + admin reason",
        rejectReasonText.includes("Sababu:") && rejectReasonText.includes(REJECT_REASON_SW),
        rejectReasonText
      );

      const quotedDom = await waitForDom<{
        actionCount: number;
        hasPay: boolean;
        payHref: string | null;
        hasAsk: boolean;
        hasCancel: boolean;
        askText: string;
        cancelText: string;
        threadText: string;
        hasReply: boolean;
      }>(chrome, `(() => {
        const card = document.querySelector('[data-request-id="${CAT_QUOTED}"]');
        if (!card) return null;
        const actions = card.querySelector('.catering-request-card__actions');
        const askEl = card.querySelector('[data-testid="catering-ask-before-pay"]');
        if (!askEl || !(askEl.textContent || "").includes("Uliza swali kabla ya kulipa")) return null;
        const direct = actions ? [...actions.children].filter((el) => el.tagName === "A" || el.tagName === "BUTTON") : [];
        const payEl = card.querySelector('[data-testid="catering-pay"]');
        const cancelEl = card.querySelector('[data-testid="catering-cancel-request"]');
        const thread = card.querySelector('[data-testid="catering-support-thread"]');
        const reply = card.querySelector('[data-testid="catering-support-reply"]');
        return {
          actionCount: direct.length,
          hasPay: !!payEl,
          payHref: payEl ? payEl.getAttribute("href") : null,
          hasAsk: !!askEl,
          hasCancel: !!cancelEl,
          askText: askEl.textContent || "",
          cancelText: cancelEl ? cancelEl.textContent || "" : "",
          threadText: thread ? thread.textContent || "" : "",
          hasReply: !!reply,
        };
      })()`);
      check(
        "A3 DOM customer: QUOTED request shows exactly three primary actions: Pay / Ask before pay / Cancel",
        quotedDom.actionCount === 3 &&
          quotedDom.hasPay &&
          quotedDom.hasAsk &&
          quotedDom.hasCancel &&
          quotedDom.payHref === `/pay/${ORD_QUOTED}` &&
          quotedDom.askText.includes("Uliza swali kabla ya kulipa") &&
          quotedDom.cancelText.includes("Ghairi ombi"),
        JSON.stringify(quotedDom)
      );
      check(
        "A3 DOM customer: support thread renders question + team reply under the request",
        quotedDom.threadText.includes(QUESTION) &&
          quotedDom.hasReply &&
          quotedDom.threadText.includes(REPLY) &&
          quotedDom.threadText.includes("Jibu la Monana"),
        `thread=${quotedDom.threadText}`
      );

      await chrome.evaluate(`(() => {
        const card = document.querySelector('[data-request-id="${CAT_QUOTED}"]');
        card.querySelector('[data-testid="catering-ask-before-pay"]').click();
        return true;
      })()`);
      await waitForDom(
        chrome,
        `!!document.querySelector('[data-request-id="${CAT_QUOTED}"] [data-testid="catering-ask-form"]')`
      );
      await chrome.evaluate(`(() => {
        const form = document.querySelector('[data-request-id="${CAT_QUOTED}"] [data-testid="catering-ask-form"]');
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        return true;
      })()`);
      const askErr = await waitForDom<string>(
        chrome,
        `(() => {
          const el = document.querySelector('[data-testid="catering-ask-error"]');
          return el ? el.textContent.trim() : "";
        })()`
      );
      const supportCountAfterEmpty = psqlScalar(
        `SELECT count(*) FROM "SupportMessage" WHERE "contextId" = '${CAT_QUOTED}';`
      );
      check(
        "A3 DOM customer: ask form validates empty message and creates no support message",
        /swali|question|Andika/i.test(askErr) && supportCountAfterEmpty === "1",
        `error=${askErr} supportCount=${supportCountAfterEmpty}`
      );
      await chrome.evaluate(`(() => {
        const card = document.querySelector('[data-request-id="${CAT_QUOTED}"]');
        card.querySelector('[data-testid="catering-ask-close"]').click();
        return true;
      })()`);
      await waitForDom(
        chrome,
        `!document.querySelector('[data-request-id="${CAT_QUOTED}"] [data-testid="catering-ask-form"]')`
      );
      check("A3 DOM customer: closing ask form dismisses it", true);

      // A2 customer cancel flow (live DELETE, no notification path).
      await chrome.evaluate(`(() => {
        const card = document.querySelector('[data-request-id="${CAT_CANCEL_UI}"]');
        card.querySelector('[data-testid="catering-cancel-request"]').click();
        return true;
      })()`);
      await waitForDom(
        chrome,
        `!!document.querySelector('[data-request-id="${CAT_CANCEL_UI}"] [data-testid="catering-cancel-form"]')`
      );
      await chrome.evaluate(`(() => {
        const form = document.querySelector('[data-request-id="${CAT_CANCEL_UI}"] [data-testid="catering-cancel-form"]');
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        return true;
      })()`);
      const cancelErr = await waitForDom<string>(
        chrome,
        `(() => {
          const el = document.querySelector('[data-testid="catering-cancel-reason-error"]');
          return el ? el.textContent.trim() : "";
        })()`
      );
      const cancelDbAfterEmpty = pgJson<{ status: string; cancellationReason: string | null }>(
        `SELECT json_build_object('status', status, 'cancellationReason', "cancellationReason")::text FROM "CateringRequest" WHERE id = '${CAT_CANCEL_UI}';`
      );
      check(
        "A2 DOM customer: empty cancel reason shows validation error and keeps request PENDING",
        /sababu|reason/i.test(cancelErr) &&
          cancelDbAfterEmpty.status === "PENDING" &&
          cancelDbAfterEmpty.cancellationReason === null,
        `error=${cancelErr} db=${JSON.stringify(cancelDbAfterEmpty)}`
      );
      await chrome.evaluate(
        SET_INPUT_JS(
          '[data-request-id="' + CAT_CANCEL_UI + '"] [data-testid="catering-cancel-reason-input"]',
          CANCEL_REASON_UI
        )
      );
      const typedCancel = await chrome.evaluate<string>(
        `document.querySelector('[data-request-id="${CAT_CANCEL_UI}"] [data-testid="catering-cancel-reason-input"]').value`
      );
      check(
        "A2 DOM customer: cancel reason textarea accepts typed reason",
        typedCancel === CANCEL_REASON_UI,
        typedCancel
      );
      await chrome.evaluate(`(() => {
        const card = document.querySelector('[data-request-id="${CAT_CANCEL_UI}"]');
        card.querySelector('[data-testid="catering-cancel-reason-submit"]').click();
        return true;
      })()`);
      const custCancelDisplay = await waitForDom<string>(
        chrome,
        `(() => {
          const card = document.querySelector('[data-request-id="${CAT_CANCEL_UI}"]');
          if (!card) return "";
          const el = card.querySelector('[data-testid="catering-cancel-reason"]');
          const txt = el ? el.textContent || "" : "";
          return txt.includes(${JSON.stringify(CANCEL_REASON_UI)}) && txt.includes("Sababu ya kufuta") ? txt : "";
        })()`
      );
      const cancelDbFinal = pgJson<{ status: string; cancellationReason: string | null }>(
        `SELECT json_build_object('status', status, 'cancellationReason', "cancellationReason")::text FROM "CateringRequest" WHERE id = '${CAT_CANCEL_UI}';`
      );
      check(
        "A2 DOM customer: submitting cancel with reason updates card (Sababu ya kufuta) + DB CANCELLED",
        custCancelDisplay.includes(CANCEL_REASON_UI) &&
          cancelDbFinal.status === "CANCELLED" &&
          cancelDbFinal.cancellationReason === CANCEL_REASON_UI,
        `display=${custCancelDisplay} db=${JSON.stringify(cancelDbFinal)}`
      );

      // ---- A3 DOM admin messages: context label + link + thread ----
      await setBrowserSession(chrome, adminToken, adminUser, { adminLocale: "sw" });
      await chrome.send("Page.navigate", { url: `${BASE}/admin/messages` });
      const messageRowDom = await waitForDom<{ label: string; href: string }>(
        chrome,
        `(() => {
          const row = [...document.querySelectorAll("table.admin-table tbody tr")]
            .find((r) => r.textContent.includes(${JSON.stringify(QUESTION)}));
          if (!row) return null;
          const label = row.querySelector('[data-testid="message-context-label"]');
          const link = row.querySelector('[data-testid="message-context-link"]');
          const labelText = label ? label.textContent || "" : "";
          if (!label || !link || !/(Catering quote|Nukuu ya catering)/.test(labelText)) return null;
          return { label: labelText, href: link.getAttribute("href") || "" };
        })()`
      );
      check(
        "A3 DOM admin messages: row shows Catering quote/Nukuu ya catering context + /admin/catering link",
        /(Catering quote|Nukuu ya catering)/.test(messageRowDom.label) &&
          messageRowDom.href.includes("/admin/catering"),
        JSON.stringify(messageRowDom)
      );
      await chrome.evaluate(`(() => {
        const row = [...document.querySelectorAll("table.admin-table tbody tr")]
          .find((r) => r.textContent.includes(${JSON.stringify(QUESTION)}));
        const btn = row.querySelector('[data-testid^="message-open-"]');
        btn.click();
        return true;
      })()`);
      const adminThreadDom = await waitForDom<{
        detail: string;
        thread: string;
        replyDraft: string;
      }>(
        chrome,
        `(() => {
          const detail = document.querySelector('[data-testid="message-context-detail"]');
          const thread = document.querySelector('[data-testid="support-message-thread"]');
          const input = document.querySelector('[data-testid="support-reply-input"]');
          if (!detail || !thread || !input) return null;
          const detailText = detail.textContent || "";
          if (!detailText.includes(${JSON.stringify(CAT_QUOTED)})) return null;
          return {
            detail: detailText,
            thread: thread.textContent || "",
            replyDraft: input.value || "",
          };
        })()`
      );
      check(
        "A3 DOM admin messages: open thread shows context detail with request id + question + saved reply",
        /(Catering quote|Nukuu ya catering)/.test(adminThreadDom.detail) &&
          adminThreadDom.detail.includes(CAT_QUOTED) &&
          adminThreadDom.thread.includes(QUESTION) &&
          adminThreadDom.replyDraft === REPLY,
        `detail=${adminThreadDom.detail} thread=${adminThreadDom.thread} reply=${adminThreadDom.replyDraft}`
      );

      // ---- A4 DOM admin: terminal-only delete button + confirm + removal ----
      await chrome.send("Page.navigate", { url: `${BASE}/admin/catering` });
      await waitForDom(
        chrome,
        `!!document.querySelector('tr[data-request-id="${CAT_HD_UI}"]') && !!document.querySelector('tr[data-request-id="${CAT_HD_OPEN}"]')`
      );
      const hardDeleteButtons = await waitForDom<{
        openHasDelete: boolean;
        terminalHasDelete: boolean;
        terminalButtonText: string;
        uiCancelReason: string;
      }>(
        chrome,
        `(() => {
          const openRow = document.querySelector('tr[data-request-id="${CAT_HD_OPEN}"]');
          const termRow = document.querySelector('tr[data-request-id="${CAT_HD_UI}"]');
          const cancelUiRow = document.querySelector('tr[data-request-id="${CAT_CANCEL_UI}"]');
          const termBtn = termRow.querySelector('[data-testid="catering-hard-delete"]');
          const reasonEl = cancelUiRow ? cancelUiRow.querySelector('[data-testid="catering-cancel-reason-display"]') : null;
          if (!openRow || !termRow || !cancelUiRow || !termBtn || !reasonEl) return null;
          const btnText = termBtn.textContent || "";
          if (!/(Futa kabisa|Delete permanently)/.test(btnText)) return null;
          return {
            openHasDelete: !!openRow.querySelector('[data-testid="catering-hard-delete"]'),
            terminalHasDelete: true,
            terminalButtonText: btnText,
            uiCancelReason: reasonEl.textContent || "",
          };
        })()`
      );
      check(
        "A4 DOM admin: Delete permanently button shown only on terminal rows",
        !hardDeleteButtons.openHasDelete &&
          hardDeleteButtons.terminalHasDelete &&
          /(Futa kabisa|Delete permanently)/.test(hardDeleteButtons.terminalButtonText),
        JSON.stringify(hardDeleteButtons)
      );
      check(
        "A2 DOM admin: UI-cancelled request displays its cancellation reason on admin page",
        hardDeleteButtons.uiCancelReason.includes(CANCEL_REASON_UI) &&
          /(Sababu ya kufuta|Cancellation reason)/.test(hardDeleteButtons.uiCancelReason),
        hardDeleteButtons.uiCancelReason
      );

      await chrome.evaluate(`(() => {
        window.__ceConfirms = [];
        window.confirm = (msg) => {
          window.__ceConfirms.push(String(msg));
          return false;
        };
        const row = document.querySelector('tr[data-request-id="${CAT_HD_UI}"]');
        row.querySelector('[data-testid="catering-hard-delete"]').click();
        return true;
      })()`);
      await new Promise((r) => setTimeout(r, 700));
      const confirmMsgs = await chrome.evaluate<string[]>(`window.__ceConfirms || []`);
      const hdUiCountAfterDecline = psqlScalar(
        `SELECT count(*) FROM "CateringRequest" WHERE id = '${CAT_HD_UI}';`
      );
      check(
        "A4 DOM admin: hard delete asks Futa kabisa? confirmation; declining keeps the row",
        confirmMsgs.length === 1 &&
          /(Futa kabisa\? Hii haiwezi kurudishwa|Delete permanently\? This cannot be undone)/.test(
            confirmMsgs[0]
          ) &&
          hdUiCountAfterDecline === "1",
        `confirm=${confirmMsgs[0] ?? "<none>"} count=${hdUiCountAfterDecline}`
      );

      await chrome.evaluate(`(() => {
        window.confirm = () => true;
        const row = document.querySelector('tr[data-request-id="${CAT_HD_UI}"]');
        row.querySelector('[data-testid="catering-hard-delete"]').click();
        return true;
      })()`);
      await waitForDom(
        chrome,
        `!!document.querySelector("table.admin-table") && !document.querySelector('tr[data-request-id="${CAT_HD_UI}"]')`
      );
      const hdUiCountAfterAccept = psqlScalar(
        `SELECT count(*) FROM "CateringRequest" WHERE id = '${CAT_HD_UI}';`
      );
      check(
        "A4 DOM admin: accepting confirmation removes the terminal request from UI + DB",
        hdUiCountAfterAccept === "0",
        `count=${hdUiCountAfterAccept}`
      );

      // ---- E1 DOM admin: itemized inputs + live total + prefilled quoted row ----
      await chrome.send("Page.navigate", {
        url: `${BASE}/admin/restaurant/social-orders`,
      });
      await waitForDom(
        chrome,
        `[...document.querySelectorAll("table.admin-table tbody tr")].some((r) => r.textContent.includes(${JSON.stringify(SOCIAL_UI_DISH)}))`
      );
      const quoteInputsExist = await chrome.evaluate<boolean>(`(() => {
        const row = [...document.querySelectorAll("table.admin-table tbody tr")]
          .find((r) => r.textContent.includes(${JSON.stringify(SOCIAL_UI_DISH)}));
        if (!row) return false;
        return ["social-order-items-cost","social-order-surcharge","social-order-delivery-fee","social-order-admin-note"]
          .every((id) => !!row.querySelector('[data-testid="' + id + '"]'));
      })()`);
      check(
        "E1 DOM admin: pending row shows Bidhaa/Ziada/Usafiri inputs + note field",
        quoteInputsExist
      );
      for (const [testId, value] of [
        ["social-order-items-cost", "20000"],
        ["social-order-surcharge", "4000"],
        ["social-order-delivery-fee", "2000"],
        ["social-order-admin-note", "TEST draft note"],
      ] as const) {
        await chrome.evaluate(setRowInputJs(SOCIAL_UI_DISH, testId, value));
      }
      const draftTotalText = await waitForDom<string>(
        chrome,
        `(() => {
          const row = [...document.querySelectorAll("table.admin-table tbody tr")]
            .find((r) => r.textContent.includes(${JSON.stringify(SOCIAL_UI_DISH)}));
          if (!row) return "";
          const total = row.querySelector('[data-testid="social-order-quote-total"]');
          const txt = total ? total.textContent || "" : "";
          return txt.includes("TZS 26,000") ? txt : "";
        })()`
      );
      const draftNoteValue = await chrome.evaluate<string>(`(() => {
        const row = [...document.querySelectorAll("table.admin-table tbody tr")]
          .find((r) => r.textContent.includes(${JSON.stringify(SOCIAL_UI_DISH)}));
        const el = row ? row.querySelector('[data-testid="social-order-admin-note"]') : null;
        return el ? el.value : "";
      })()`);
      const socialUiDb = pgJson<{ status: string; quotedPrice: number | null; itemsCost: number | null }>(
        `SELECT json_build_object('status', status, 'quotedPrice', "quotedPrice", 'itemsCost', "itemsCost")::text FROM "RestaurantCustomOrder" WHERE id = '${SOCIAL_UI}';`
      );
      check(
        "E1 DOM admin: typing 20000 + 4000 + 2000 displays live total TZS 26,000 without persisting",
        draftTotalText.includes("TZS 26,000") &&
          draftNoteValue === "TEST draft note" &&
          socialUiDb.status === "PENDING" &&
          socialUiDb.quotedPrice === null &&
          socialUiDb.itemsCost === null,
        `total=${draftTotalText} note=${draftNoteValue} db=${JSON.stringify(socialUiDb)}`
      );

      await chrome.evaluate(SET_SELECT_JS(".admin-dash select.admin-input", "QUOTED"));
      await waitForDom(
        chrome,
        `[...document.querySelectorAll("table.admin-table tbody tr")].some((r) => r.textContent.includes(${JSON.stringify(SOCIAL_SW_DISH)}))`
      );
      const quotedAdminRow = await chrome.evaluate<{
        itemsCost: string;
        surcharge: string;
        deliveryFee: string;
        adminNote: string;
        totalText: string;
      }>(`(() => {
        const row = [...document.querySelectorAll("table.admin-table tbody tr")]
          .find((r) => r.textContent.includes(${JSON.stringify(SOCIAL_SW_DISH)}));
        if (!row) return null;
        const val = (id) => {
          const el = row.querySelector('[data-testid="' + id + '"]');
          return el ? el.value || "" : "";
        };
        const total = row.querySelector('[data-testid="social-order-quote-total"]');
        return {
          itemsCost: val("social-order-items-cost"),
          surcharge: val("social-order-surcharge"),
          deliveryFee: val("social-order-delivery-fee"),
          adminNote: val("social-order-admin-note"),
          totalText: total ? total.textContent || "" : "",
        };
      })()`);
      check(
        "E1 DOM admin: QUOTED row is prefilled with 25000/5000/3000 + note field + total TZS 33,000",
        quotedAdminRow.itemsCost === "25000" &&
          quotedAdminRow.surcharge === "5000" &&
          quotedAdminRow.deliveryFee === "3000" &&
          quotedAdminRow.totalText.includes("TZS 33,000"),
        JSON.stringify(quotedAdminRow)
      );

      // ---- E1 DOM customer: request breakdown + order detail breakdown ----
      await setBrowserSession(chrome, swToken, swUser, { appLocale: "sw" });
      await chrome.send("Page.navigate", {
        url: `${BASE}/restaurant/social-order/requests`,
      });
      const customerBreakdownDom = await waitForDom<{
        breakdown: string;
        legacyHasBreakdown: boolean;
        legacyText: string;
      }>(
        chrome,
        `(() => {
          const cards = [...document.querySelectorAll(".custom-order-request-card")];
          const swCard = cards.find((c) => c.textContent.includes(${JSON.stringify(SOCIAL_SW_DISH)}));
          const legacyCard = cards.find((c) => c.textContent.includes(${JSON.stringify(SOCIAL_LEGACY_DISH)}));
          if (!swCard || !legacyCard) return null;
          const breakdown = swCard.querySelector('[data-testid="custom-order-quote-breakdown"]');
          const btxt = breakdown ? breakdown.textContent || "" : "";
          if (!btxt.includes("Bidhaa:") || !btxt.includes("Jumla:") || !btxt.includes("TZS 33,000")) return null;
          return {
            breakdown: btxt,
            legacyHasBreakdown: !!legacyCard.querySelector('[data-testid="custom-order-quote-breakdown"]'),
            legacyText: legacyCard.textContent || "",
          };
        })()`
      );
      check(
        "E1 DOM customer requests: SW breakdown shows Bidhaa/Ziada/Usafiri/Jumla with amounts",
        customerBreakdownDom.breakdown.includes("Bidhaa: TZS 25,000") &&
          customerBreakdownDom.breakdown.includes("Ziada: TZS 5,000") &&
          customerBreakdownDom.breakdown.includes("Usafiri: TZS 3,000") &&
          customerBreakdownDom.breakdown.includes("Jumla: TZS 33,000"),
        customerBreakdownDom.breakdown
      );
      check(
        "E1 DOM customer requests: legacy single-price quote has no itemized breakdown",
        !customerBreakdownDom.legacyHasBreakdown &&
          customerBreakdownDom.legacyText.includes("TZS 18,500"),
        `hasBreakdown=${customerBreakdownDom.legacyHasBreakdown} text=${customerBreakdownDom.legacyText.slice(0, 160)}`
      );

      await chrome.send("Page.navigate", {
        url: `${BASE}/account/orders/${swOrderId}`,
      });
      const orderBreakdownDom = await waitForDom<{
        items: string;
        surcharge: string;
        delivery: string;
        total: string;
        pageText: string;
      }>(
        chrome,
        `(() => {
          const root = document.querySelector('[data-testid="order-emergency-breakdown"]');
          if (!root) return null;
          const get = (id) => {
            const el = root.querySelector('[data-testid="' + id + '"]');
            return el ? el.textContent || "" : "";
          };
          const items = get("order-breakdown-items");
          if (!items.includes("TZS 25,000")) return null;
          return {
            items,
            surcharge: get("order-breakdown-surcharge"),
            delivery: get("order-breakdown-delivery"),
            total: get("order-breakdown-total"),
            pageText: document.body.innerText,
          };
        })()`
      );
      check(
        "E1 DOM order detail: emergency breakdown shows Bidhaa 25,000 / Ziada 5,000 / Usafiri 3,000 / Jumla 33,000",
        /(Bidhaa|Items)/.test(orderBreakdownDom.items) &&
          orderBreakdownDom.items.includes("TZS 25,000") &&
          /(Ziada|Surcharge)/.test(orderBreakdownDom.surcharge) &&
          orderBreakdownDom.surcharge.includes("TZS 5,000") &&
          /(Usafiri|Delivery)/.test(orderBreakdownDom.delivery) &&
          orderBreakdownDom.delivery.includes("TZS 3,000") &&
          /(Jumla|Total)/.test(orderBreakdownDom.total) &&
          orderBreakdownDom.total.includes("TZS 33,000"),
        JSON.stringify(orderBreakdownDom).slice(0, 350)
      );
      check(
        "E1 DOM order detail: note also shows Special Orders + Bidhaa/Ziada/Usafiri/Jumla lines",
        orderBreakdownDom.pageText.includes("Special Orders:") &&
          orderBreakdownDom.pageText.includes("Bidhaa: TZS 25,000") &&
          orderBreakdownDom.pageText.includes("Jumla: TZS 33,000"),
        orderBreakdownDom.pageText.replace(/\n/g, " | ").slice(0, 300)
      );
    } else {
      console.log("  SKIP live DOM checks — Chrome binary not found (CHROME_PATH)");
    }
  } finally {
    if (chrome) {
      try {
        await chrome.close();
      } catch {
        /* ignore */
      }
    }
    try {
      cleanupTestData();
    } catch (err) {
      console.log(`  FAIL cleanup — ${err instanceof Error ? err.message : String(err)}`);
      failed++;
      failures.push(`cleanup: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      const leftover = psqlScalar(`
        SELECT (SELECT count(*) FROM "CateringRequest" WHERE id LIKE 'testce_%' OR "userId" LIKE 'testce_%')
             + (SELECT count(*) FROM "RestaurantCustomOrder" WHERE id LIKE 'testce_%' OR "userId" LIKE 'testce_%')
             + (SELECT count(*) FROM "SupportMessage" WHERE id LIKE 'testce_%' OR "contextId" LIKE 'testce_%' OR phone IN ('${SW_PHONE}','${EN_PHONE}'))
             + (SELECT count(*) FROM "Order" WHERE id LIKE 'testce_%' OR "userId" LIKE 'testce_%')
             + (SELECT count(*) FROM "Payment" WHERE id LIKE 'testce_%')
             + (SELECT count(*) FROM "User" WHERE id LIKE 'testce_%' OR phone IN ('${ADMIN_PHONE}','${SW_PHONE}','${EN_PHONE}'));
      `);
      check("cleanup: all TEST records removed", leftover === "0", `leftover=${leftover}`);
    } catch (err) {
      console.log(`  WARN cleanup verification failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      const { prisma } = await import("@monana/db");
      await prisma.$disconnect();
    } catch {
      /* ignore */
    }
    stopDbTunnel();
    if (stubServer) await new Promise<void>((resolve) => stubServer.close(() => resolve()));
  }

  console.log(`\n== SUMMARY: ${passed} passed, ${failed} failed ==`);
  if (failures.length) {
    console.log("FAILURES:");
    for (const f of failures) console.log(` - ${f}`);
  }
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error("FATAL:", err instanceof Error ? err.message : err);
  stopDbTunnel();
  process.exit(1);
});



