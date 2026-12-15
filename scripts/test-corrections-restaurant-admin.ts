/**
 * Corrections tests — package "restaurant-admin"
 * T1: admin must give a reason when rejecting a restaurant special order;
 *     customer sees it; customer is notified on WhatsApp.
 * T2: admin orders and payments rendered as compact lists; clicking a row
 *     opens a popup with complete details; actions still work; APIs feed
 *     everything the popups need.
 *
 * Run: WEB_URL=http://127.0.0.1:3000 npx tsx scripts/test-corrections-restaurant-admin.ts
 *
 * Safety: NEVER sends a real WhatsApp message. Any route path that triggers a
 * notification (special-order PATCH, order PATCH, payment confirm/reject) is
 * invoked in-process with BOT_URL pointed at a throwaway local stub server on
 * 127.0.0.1:4599. Live web endpoints used are read-only or reject before notify.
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
const DB_TUNNEL_NAME = "monana-restadmin-tunnel";
const DB_TUNNEL_PORT = Number(process.env.ADMIN_TEST_DB_PORT ?? 15435);
const DOM_PORT = Number(process.env.ADMIN_TEST_DOM_PORT ?? 9341);
const CHROME_PATH = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].find((p): p is string => !!p && existsSync(p));

const TEST_ADMIN_ID = "testra_admin";
const TEST_ADMIN_PHONE = "255700000920";
const TEST_ADMIN_PWD = `TEST-${Math.random().toString(36).slice(2)}-restadmin`;
const TEST_USER_ID = "testra_user_1";
const TEST_USER_PHONE = "255700000921";
const TEST_USER_EN_ID = "testra_user_en";
const TEST_USER_EN_PHONE = "255700000922";
const TEST_GIFT_PHONE = "255700000923";
const TEST_PAYER_PHONE = "255700000924";

const TEST_SOCIAL_SW_ID = "testra_social_sw";
const TEST_SOCIAL_EN_ID = "testra_social_en";
const TEST_SOCIAL_PENDING_ID = "testra_social_pending";
const TEST_DISH_SW = "TEST Special Samaki";
const TEST_DISH_EN = "TEST Special Wali";
const TEST_DISH_PENDING = "TEST Special Pending Modal";
const TEST_REASON_SW = "TEST sababu: hakuna samaki leo";
const TEST_REASON_EN = "TEST reason: dish unavailable today";

const TEST_PKG_ID = "testra_pkg_1";
const TEST_PKG_NAME = "TEST RestaurantAdmin Package";
const TEST_SUB_ID = "testra_sub_1";
const TEST_ORDER_ID = "testra_order_1";
const TEST_PAYMENT_ID = "testra_payment_1";
const TEST_ORDER_ADVANCE_ID = "testra_order_2";
const TEST_PAYMENT_ADVANCE_ID = "testra_payment_2";
const TEST_ORDER_CANCEL_ID = "testra_order_3";
const TEST_PAYMENT_CANCEL_ID = "testra_payment_3";
const TEST_ORDER_CONFIRM_ID = "testra_order_4";
const TEST_PAYMENT_CONFIRM_ID = "testra_payment_4";
const TEST_ORDER_REJECT_ID = "testra_order_5";
const TEST_PAYMENT_REJECT_ID = "testra_payment_5";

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
    const ok = needles.every((n) => {
      const r = spawnSync(
        "docker",
        ["compose", "exec", "-T", "web", "grep", "-qF", "-e", n, f],
        { cwd: REPO, encoding: "utf8" }
      );
      return r.status === 0;
    });
    if (ok) return { ok: true, missing: [] };
    // collect which needles are absent in the first file for diagnostics
    if (f === files[0]) {
      for (const n of needles) {
        const r = spawnSync(
          "docker",
          ["compose", "exec", "-T", "web", "grep", "-qF", "-e", n, f],
          { cwd: REPO, encoding: "utf8" }
        );
        if (r.status !== 0) missing.push(n);
      }
    }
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
  const profileDir = mkdtempSync(path.join(os.tmpdir(), "monana-restadmin-chrome-"));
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
  throw new Error(`DOM wait timeout: ${expression.slice(0, 120)}${lastErr ? ` (${lastErr})` : ""}`);
}

async function setBrowserSession(
  chrome: ChromeHandle,
  token: string,
  user: { id: string; name: string | null; phone: string; role: string }
) {
  await chrome.send("Page.navigate", { url: `${BASE}/` });
  await waitForDom(chrome, `document.readyState === "complete"`);
  await chrome.evaluate(`(() => {
    localStorage.setItem("monana_token", ${JSON.stringify(token)});
    localStorage.setItem("monana_user", ${JSON.stringify(JSON.stringify(user))});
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

// ---- cleanup ----
function cleanupTestData() {
  psql(`
    DELETE FROM "KitchenQueue" WHERE "orderId" LIKE 'testra_%';
    DELETE FROM "OrderItem" WHERE "orderId" LIKE 'testra_%';
    DELETE FROM "Payment" WHERE id LIKE 'testra_%' OR "orderId" LIKE 'testra_%' OR "userId" LIKE 'testra_%';
    DELETE FROM "Order" WHERE id LIKE 'testra_%' OR "userId" LIKE 'testra_%';
    DELETE FROM "RestaurantCustomOrder" WHERE id LIKE 'testra_%' OR "userId" LIKE 'testra_%';
    DELETE FROM "GrocerySubscription" WHERE id LIKE 'testra_%' OR "userId" LIKE 'testra_%';
    DELETE FROM "GroceryPackage" WHERE id LIKE 'testra_%';
    DELETE FROM "User" WHERE id LIKE 'testra_%' OR phone IN ('${TEST_ADMIN_PHONE}','${TEST_USER_PHONE}','${TEST_USER_EN_PHONE}');
  `);
}

async function main() {
  let adminToken = "";
  let userToken = "";
  let userEnToken = "";
  let chrome: ChromeHandle | null = null;

  await startStub();
  await startDbTunnel();

  try {
    cleanupTestData();

    const bcrypt = (await import("bcryptjs")).default;
    const jwt = (await import("jsonwebtoken")).default;
    const adminHash = await bcrypt.hash(TEST_ADMIN_PWD, 10);
    psql(`
      INSERT INTO "User" (id, phone, name, role, password, locale, "createdAt", "updatedAt") VALUES
        ('${TEST_ADMIN_ID}', '${TEST_ADMIN_PHONE}', 'TEST Admin RestaurantAdmin', 'ADMIN', '${adminHash}', 'en', now(), now()),
        ('${TEST_USER_ID}', '${TEST_USER_PHONE}', 'TEST Customer RestaurantAdmin', 'CUSTOMER', NULL, 'sw', now(), now()),
        ('${TEST_USER_EN_ID}', '${TEST_USER_EN_PHONE}', 'TEST Customer EN RestaurantAdmin', 'CUSTOMER', NULL, 'en', now(), now());

      INSERT INTO "RestaurantCustomOrder"
        (id, "userId", "dishName", "specialRequirements", "requestedFor", status, channel, address, "createdAt", "updatedAt") VALUES
        ('${TEST_SOCIAL_SW_ID}', '${TEST_USER_ID}', '${TEST_DISH_SW}', 'TEST extra spicy', now() + interval '1 day', 'PENDING', 'WEB', 'TEST Mtaa 1', now(), now()),
        ('${TEST_SOCIAL_EN_ID}', '${TEST_USER_EN_ID}', '${TEST_DISH_EN}', NULL, now() + interval '1 day', 'PENDING', 'WEB', NULL, now(), now()),
        ('${TEST_SOCIAL_PENDING_ID}', '${TEST_USER_ID}', '${TEST_DISH_PENDING}', 'TEST modal check', now() - interval '1 hour', 'PENDING', 'WEB', 'TEST Mtaa 2', now(), now());

      INSERT INTO "GroceryPackage"
        (id, name, description, kind, price, items, "deliveriesPerMonth", "discountPercent", "freeDelivery", "orderCutoffHours", active, "createdAt", "updatedAt") VALUES
        ('${TEST_PKG_ID}', '${TEST_PKG_NAME}', 'TEST package', 'WEEKLY_BASKET', 50000, '[]'::jsonb, 1, 0, false, 48, true, now(), now());

      INSERT INTO "GrocerySubscription"
        (id, "userId", "packageId", frequency, status, address, channel, "deliveriesPerMonth", "createdAt", "updatedAt") VALUES
        ('${TEST_SUB_ID}', '${TEST_USER_ID}', '${TEST_PKG_ID}', 'WEEKLY', 'ACTIVE', 'TEST Mtaa wa Admin', 'WEB', 1, now(), now());

      INSERT INTO "Order"
        (id, "userId", module, status, channel, subtotal, "deliveryFee", total, address, note, "giftToName", "giftToPhone", "orderType", "subscriptionId", "scheduledFor", "paymentTiming", "createdAt", "updatedAt") VALUES
        ('${TEST_ORDER_ID}', '${TEST_USER_ID}', 'GROCERY', 'PENDING', 'WEB', 20000, 3000, 23000, 'TEST 123 Gift Street', 'TEST note for order detail', 'TEST Gift Name', '${TEST_GIFT_PHONE}', 'ON_DEMAND', '${TEST_SUB_ID}', now() + interval '1 day', 'PAY_NOW', now(), now());

      INSERT INTO "OrderItem" (id, "orderId", name, unit, quantity, price) VALUES
        ('testra_item_1', '${TEST_ORDER_ID}', 'TEST Ugali', 'PIECE', 2, 8000),
        ('testra_item_2', '${TEST_ORDER_ID}', 'TEST Maharage', 'PIECE', 1, 4000);

      INSERT INTO "Payment"
        (id, "orderId", "userId", amount, method, status, reference, provider, "payerPhone", "createdAt", "updatedAt") VALUES
        ('${TEST_PAYMENT_ID}', '${TEST_ORDER_ID}', '${TEST_USER_ID}', 23000, 'MANUAL_LIPA_NAMBA', 'AWAITING_CONFIRMATION', 'TESTRA-REF-001', 'MANUAL', '${TEST_PAYER_PHONE}', now(), now());

      INSERT INTO "Order"
        (id, "userId", module, status, channel, subtotal, "deliveryFee", total, address, "paymentTiming", "createdAt", "updatedAt") VALUES
        ('${TEST_ORDER_ADVANCE_ID}', '${TEST_USER_ID}', 'RESTAURANT', 'PENDING', 'WEB', 10000, 0, 10000, 'TEST Advance Street', 'PAY_NOW', now(), now()),
        ('${TEST_ORDER_CANCEL_ID}', '${TEST_USER_ID}', 'RESTAURANT', 'PENDING', 'WEB', 12000, 0, 12000, 'TEST Cancel Street', 'PAY_NOW', now(), now()),
        ('${TEST_ORDER_CONFIRM_ID}', '${TEST_USER_ID}', 'RESTAURANT', 'PENDING', 'WEB', 15000, 0, 15000, 'TEST Confirm Street', 'PAY_NOW', now(), now()),
        ('${TEST_ORDER_REJECT_ID}', '${TEST_USER_ID}', 'RESTAURANT', 'PENDING', 'WEB', 17000, 0, 17000, 'TEST Reject Street', 'PAY_NOW', now(), now());

      INSERT INTO "Payment"
        (id, "orderId", "userId", amount, method, status, reference, "payerPhone", "createdAt", "updatedAt") VALUES
        ('${TEST_PAYMENT_ADVANCE_ID}', '${TEST_ORDER_ADVANCE_ID}', '${TEST_USER_ID}', 10000, 'MANUAL_LIPA_NAMBA', 'PAID', 'TESTRA-REF-002', '${TEST_PAYER_PHONE}', now(), now()),
        ('${TEST_PAYMENT_CANCEL_ID}', '${TEST_ORDER_CANCEL_ID}', '${TEST_USER_ID}', 12000, 'MANUAL_LIPA_NAMBA', 'PENDING', 'TESTRA-REF-003', '${TEST_PAYER_PHONE}', now(), now()),
        ('${TEST_PAYMENT_CONFIRM_ID}', '${TEST_ORDER_CONFIRM_ID}', '${TEST_USER_ID}', 15000, 'MANUAL_LIPA_NAMBA', 'AWAITING_CONFIRMATION', 'TESTRA-REF-004', '${TEST_PAYER_PHONE}', now(), now()),
        ('${TEST_PAYMENT_REJECT_ID}', '${TEST_ORDER_REJECT_ID}', '${TEST_USER_ID}', 17000, 'MANUAL_LIPA_NAMBA', 'AWAITING_CONFIRMATION', 'TESTRA-REF-005', '${TEST_PAYER_PHONE}', now(), now());
    `);

    const login = await http<{ token: string; user: { id: string; role: string } }>(
      "POST",
      "/api/auth/login",
      undefined,
      { phone: TEST_ADMIN_PHONE, password: TEST_ADMIN_PWD }
    );
    adminToken = login.json?.data?.token ?? "";
    check(
      "setup: TEST admin login via /api/auth/login",
      !!adminToken && login.json?.data?.user?.role === "ADMIN",
      login.json?.error ?? `HTTP ${login.status}`
    );
    userToken = jwt.sign(
      { sub: TEST_USER_ID, role: "CUSTOMER", phone: TEST_USER_PHONE },
      dotenv.JWT_SECRET,
      { expiresIn: "1h" }
    );
    userEnToken = jwt.sign(
      { sub: TEST_USER_EN_ID, role: "CUSTOMER", phone: TEST_USER_EN_PHONE },
      dotenv.JWT_SECRET,
      { expiresIn: "1h" }
    );

    // In-process route handlers (notifications hit the local stub, never real WhatsApp).
    const socialRoute = await import("../apps/web/app/api/restaurant/social-orders/[id]/route");
    const orderRoute = await import("../apps/web/app/api/orders/[id]/route");
    const paymentConfirmRoute = await import("../apps/web/app/api/payments/confirm/route");

    async function invoke(
      handler: (req: Request, ctx?: unknown) => Promise<Response> | Response,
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
    const socialPatch = (id: string, body: unknown, token = adminToken) =>
      invoke(
        socialRoute.PATCH as unknown as (req: Request, ctx?: unknown) => Promise<Response>,
        new Request(`http://localhost/api/restaurant/social-orders/${id}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ id }) }
      );
    const orderPatch = (id: string, body: unknown, token = adminToken) =>
      invoke(
        orderRoute.PATCH as unknown as (req: Request, ctx?: unknown) => Promise<Response>,
        new Request(`http://localhost/api/orders/${id}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ id }) }
      );
    const paymentConfirm = (body: unknown, token = adminToken) =>
      invoke(
        paymentConfirmRoute.POST,
        new Request("http://localhost/api/payments/confirm", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(body),
        })
      );

    // ══════════════════════════════════════════════════════════════
    console.log("\n== T1 — Special Order rejection reason + customer visibility ==\n");
    // ══════════════════════════════════════════════════════════════

    // 1) Rejecting without a reason is blocked server-side (live route).
    const noReason = await http<unknown>(
      "PATCH",
      `/api/restaurant/social-orders/${TEST_SOCIAL_SW_ID}`,
      adminToken,
      { status: "REJECTED" }
    );
    check(
      "T1 API: PATCH REJECTED without adminNote is rejected (400)",
      noReason.status === 400 && /sababu/i.test(noReason.json?.error ?? ""),
      `status=${noReason.status} error=${noReason.json?.error ?? ""}`
    );
    const afterNoReason = psqlScalar(
      `SELECT status || '|' || coalesce("adminNote",'<null>') FROM "RestaurantCustomOrder" WHERE id = '${TEST_SOCIAL_SW_ID}';`
    );
    check(
      "T1 DB: order remains PENDING with null adminNote after rejected attempt",
      afterNoReason === "PENDING|<null>",
      afterNoReason
    );

    // 2) Whitespace-only reason is also blocked.
    const blankReason = await http<unknown>(
      "PATCH",
      `/api/restaurant/social-orders/${TEST_SOCIAL_SW_ID}`,
      adminToken,
      { status: "REJECTED", adminNote: "   \t  " }
    );
    check(
      "T1 API: PATCH REJECTED with whitespace-only adminNote is rejected (400)",
      blankReason.status === 400 && /sababu/i.test(blankReason.json?.error ?? ""),
      `status=${blankReason.status} error=${blankReason.json?.error ?? ""}`
    );
    const afterBlankReason = psqlScalar(
      `SELECT status || '|' || coalesce("adminNote",'<null>') FROM "RestaurantCustomOrder" WHERE id = '${TEST_SOCIAL_SW_ID}';`
    );
    check(
      "T1 DB: order still PENDING/null after whitespace-only reason",
      afterBlankReason === "PENDING|<null>",
      afterBlankReason
    );

    // 3) Non-admin cannot reject.
    const nonAdminReject = await http<unknown>(
      "PATCH",
      `/api/restaurant/social-orders/${TEST_SOCIAL_SW_ID}`,
      userToken,
      { status: "REJECTED", adminNote: TEST_REASON_SW }
    );
    check(
      "T1 API: customer cannot PATCH a special-order status (403)",
      nonAdminReject.status === 403,
      `status=${nonAdminReject.status}`
    );

    // 4) Valid rejection (SW customer) via in-process handler -> notification hits stub.
    stubCaptures.length = 0;
    stubMode = "ok";
    const rejectSw = await socialPatch(TEST_SOCIAL_SW_ID, {
      status: "REJECTED",
      adminNote: `  ${TEST_REASON_SW}  `,
    });
    const rejectSwData = (rejectSw.json?.data ?? {}) as {
      id?: string;
      status?: string;
      adminNote?: string | null;
    };
    check(
      "T1 API: admin PATCH REJECTED with reason saves status REJECTED + trimmed adminNote",
      rejectSw.status === 200 &&
        rejectSwData.id === TEST_SOCIAL_SW_ID &&
        rejectSwData.status === "REJECTED" &&
        rejectSwData.adminNote === TEST_REASON_SW,
      `status=${rejectSw.status} bodyStatus=${rejectSwData.status} note=${rejectSwData.adminNote ?? ""} error=${rejectSw.json?.error ?? ""}`
    );
    const sendSw = stubCaptures.find((c) => c.path === "/send" && c.phone === TEST_USER_PHONE);
    check(
      "T1 notify: WhatsApp bridge called once to normalized customer phone with SW rejection message",
      stubCaptures.filter((c) => c.path === "/send").length === 1 &&
        !!sendSw &&
        (sendSw.text ?? "").includes("Order yako ya special") &&
        (sendSw.text ?? "").includes(TEST_DISH_SW) &&
        (sendSw.text ?? "").includes(`Sababu: ${TEST_REASON_SW}`) &&
        !!sendSw.headers["x-bot-shared-secret"],
      `captures=${stubCaptures.length} text=${sendSw?.text ?? "<none>"}`
    );
    const dbRejected = psqlScalar(
      `SELECT status || '|' || coalesce("adminNote",'') FROM "RestaurantCustomOrder" WHERE id = '${TEST_SOCIAL_SW_ID}';`
    );
    check(
      "T1 DB: persisted status REJECTED + adminNote reason",
      dbRejected === `REJECTED|${TEST_REASON_SW}`,
      dbRejected
    );

    // 5) Customer-facing API returns the rejection reason.
    const customerList = await http<{ items: { id: string; status: string; adminNote: string | null }[] }>(
      "GET",
      `/api/restaurant/social-orders?userId=${TEST_USER_ID}`,
      userToken
    );
    const customerRow = (customerList.json?.data?.items ?? []).find((r) => r.id === TEST_SOCIAL_SW_ID);
    check(
      "T1 API customer list: GET /api/restaurant/social-orders?userId includes status REJECTED + adminNote reason",
      customerList.status === 200 &&
        !!customerRow &&
        customerRow.status === "REJECTED" &&
        customerRow.adminNote === TEST_REASON_SW,
      `status=${customerList.status} row=${JSON.stringify(customerRow)}`
    );
    const customerDetail = await http<{ id: string; status: string; adminNote: string | null }>(
      "GET",
      `/api/restaurant/social-orders/${TEST_SOCIAL_SW_ID}`,
      userToken
    );
    check(
      "T1 API customer detail: GET /api/restaurant/social-orders/{id} includes adminNote reason",
      customerDetail.status === 200 &&
        customerDetail.json?.data?.status === "REJECTED" &&
        customerDetail.json?.data?.adminNote === TEST_REASON_SW,
      `status=${customerDetail.status} note=${customerDetail.json?.data?.adminNote ?? ""}`
    );
    const adminRejectedList = await http<{ items: { id: string; adminNote: string | null }[] }>(
      "GET",
      `/api/restaurant/social-orders?status=REJECTED&q=${encodeURIComponent(TEST_DISH_SW)}`,
      adminToken
    );
    check(
      "T1 API admin list: status=REJECTED filter returns the order with reason",
      adminRejectedList.status === 200 &&
        (adminRejectedList.json?.data?.items ?? []).some(
          (r) => r.id === TEST_SOCIAL_SW_ID && r.adminNote === TEST_REASON_SW
        ),
      `status=${adminRejectedList.status}`
    );

    // 6) EN customer gets the English rejection copy with reason.
    stubCaptures.length = 0;
    const rejectEn = await socialPatch(TEST_SOCIAL_EN_ID, {
      status: "REJECTED",
      adminNote: TEST_REASON_EN,
    });
    const sendEn = stubCaptures.find((c) => c.path === "/send" && c.phone === TEST_USER_EN_PHONE);
    check(
      "T1 notify EN: English rejection message includes dish + 'Reason: <reason>'",
      rejectEn.status === 200 &&
        !!sendEn &&
        (sendEn.text ?? "").includes("Special Order") &&
        (sendEn.text ?? "").includes(TEST_DISH_EN) &&
        (sendEn.text ?? "").includes(`Reason: ${TEST_REASON_EN}`),
      `status=${rejectEn.status} text=${sendEn?.text ?? "<none>"}`
    );

    // 7) UI source + built bundle markers.
    const socialPageSrc = readFileSync(
      path.join(REPO, "apps/web/app/(admin)/admin/restaurant/social-orders/page.tsx"),
      "utf8"
    );
    check(
      "T1 UI source: reject opens modal requiring non-empty reason and PATCHes adminNote",
      socialPageSrc.includes("adminNote") &&
        socialPageSrc.includes("social-order-reject-modal") &&
        socialPageSrc.includes("social-order-reject-reason") &&
        socialPageSrc.includes("social-order-reject-confirm") &&
        socialPageSrc.includes("social-order-reject-error") &&
        /if\s*\(\s*!reason\s*\)/.test(socialPageSrc) &&
        socialPageSrc.includes('next === "REJECTED" ? openReject(row)') &&
        !socialPageSrc.includes('updateStatus(row.id, "REJECTED")')
    );
    const customerViewSrc = readFileSync(
      path.join(REPO, "apps/web/components/customer/CustomOrderRequestsView.tsx"),
      "utf8"
    );
    check(
      "T1 UI source: customer requests view renders adminNote as Reason/Sababu when REJECTED",
      customerViewSrc.includes('row.status === "REJECTED" && row.adminNote') &&
        customerViewSrc.includes("custom-order-reject-reason") &&
        customerViewSrc.includes("customOrderRejectReason")
    );
    const customOrdersSrc = readFileSync(path.join(REPO, "services/restaurant/custom-orders.ts"), "utf8");
    check(
      "T1 service source: updateCustomOrderStatus requires note on REJECTED",
      /data\.status\s*===\s*"REJECTED"\s*&&\s*!note/.test(customOrdersSrc) &&
        customOrdersSrc.includes("data.adminNote?.trim() || null")
    );
    const socialRouteSrc = readFileSync(
      path.join(REPO, "apps/web/app/api/restaurant/social-orders/[id]/route.ts"),
      "utf8"
    );
    check(
      "T1 route source: PATCH calls notifyCustomerSocialOrderRejected with adminNote reason",
      socialRouteSrc.includes("notifyCustomerSocialOrderRejected") &&
        socialRouteSrc.includes("reason: updated.adminNote")
    );
    const notifSrc = readFileSync(path.join(REPO, "services/notifications/index.ts"), "utf8");
    check(
      "T1 notifications source: bilingual EN+SW notifyCustomerSocialOrderRejected copy",
      notifSrc.includes("export async function notifyCustomerSocialOrderRejected") &&
        notifSrc.includes("Order yako ya special") &&
        notifSrc.includes("Sababu: ${reason}") &&
        notifSrc.includes("Special Order") &&
        notifSrc.includes("Reason: ${reason}")
    );
    const adminI18nSrc = readFileSync(path.join(REPO, "apps/web/lib/admin-i18n.ts"), "utf8");
    const webI18nSrc = readFileSync(path.join(REPO, "apps/web/lib/i18n-messages.ts"), "utf8");
    check(
      "T1 i18n: EN+SW twins for admin reject modal and customer Reason/Sababu label",
      /socialOrderRejectTitle:\s*\{\s*en:\s*"Reject Special Order",\s*sw:\s*"Kataa Special Order"/.test(
        adminI18nSrc
      ) &&
        /socialOrderRejectReasonRequired:\s*\{/.test(adminI18nSrc) &&
        /customOrderRejectReason:\s*\{\s*en:\s*"Reason",\s*sw:\s*"Sababu"\s*\}/.test(webI18nSrc)
    );
    const socialChunks = containerGrepFiles(["social-order-reject-modal"]).filter((f) =>
      f.includes("admin/restaurant/social-orders/page")
    );
    const socialChunkCheck = socialChunks.length
      ? chunkContainsAll(socialChunks, [
          "social-order-reject",
          "social-order-reject-modal",
          "social-order-reject-reason",
          "social-order-reject-confirm",
          "social-order-reject-cancel",
          "social-order-reject-error",
          "social-order-reject-reason-display",
        ])
      : { ok: false, missing: ["social-order-reject-modal"] };
    check(
      "T1 bundle: built admin social-orders chunk contains reject modal/reason/error testids",
      socialChunkCheck.ok,
      `missing=${socialChunkCheck.missing.join(",")}`
    );
    const custChunks = containerGrepFiles(["custom-order-reject-reason"]).filter((f) =>
      f.includes("social-order/requests/page")
    );
    check(
      "T1 bundle: built customer social-order requests chunk contains custom-order-reject-reason",
      custChunks.length > 0,
      `found=${custChunks.join(",")}`
    );

    // ══════════════════════════════════════════════════════════════
    console.log("\n== T2 — Admin orders & payments compact lists + detail popups ==\n");
    // ══════════════════════════════════════════════════════════════

    // 1) GET /api/orders carries everything the order popup needs.
    type OrderRow = {
      id: string;
      module: string;
      status: string;
      subtotal?: string | number;
      deliveryFee?: string | number;
      total: string | number;
      address?: string | null;
      note?: string | null;
      giftToName?: string | null;
      giftToPhone?: string | null;
      channel?: string;
      orderType?: string | null;
      subscriptionId?: string | null;
      subscription?: { id: string; status?: string; frequency?: string; package?: { name?: string | null } | null } | null;
      deliveryZone?: unknown;
      createdAt?: string;
      updatedAt?: string;
      scheduledFor?: string | null;
      paymentTiming?: string;
      user: { name?: string | null; phone: string };
      items: { name: string; quantity: string | number; price?: string | number; unit?: string }[];
      payment?: {
        id?: string;
        status: string;
        reference: string | null;
        amount?: string | number;
        method?: string;
        payerPhone?: string | null;
        createdAt?: string;
        updatedAt?: string;
      } | null;
    };
    const ordersRes = await http<{ items: OrderRow[]; meta: { total: number } }>(
      "GET",
      "/api/orders?limit=100",
      adminToken
    );
    check(
      "T2 API orders: GET /api/orders?limit=100 returns 200 paginated list",
      ordersRes.status === 200 && Array.isArray(ordersRes.json?.data?.items),
      `status=${ordersRes.status}`
    );
    const orders = ordersRes.json?.data?.items ?? [];
    const o1 = orders.find((o) => o.id === TEST_ORDER_ID);
    check(
      "T2 API orders: TEST order exposes items (qty/price), delivery fee, subtotal, total, gift, address, note, customer phone/name",
      !!o1 &&
        o1.items.length === 2 &&
        o1.items.some((i) => i.name === "TEST Ugali" && Number(i.quantity) === 2 && Number(i.price) === 8000) &&
        o1.items.some((i) => i.name === "TEST Maharage" && Number(i.quantity) === 1 && Number(i.price) === 4000) &&
        Number(o1.subtotal) === 20000 &&
        Number(o1.deliveryFee) === 3000 &&
        Number(o1.total) === 23000 &&
        o1.giftToName === "TEST Gift Name" &&
        o1.giftToPhone === TEST_GIFT_PHONE &&
        o1.address === "TEST 123 Gift Street" &&
        o1.note === "TEST note for order detail" &&
        o1.user.name === "TEST Customer RestaurantAdmin" &&
        o1.user.phone === TEST_USER_PHONE,
      `order=${JSON.stringify(o1)?.slice(0, 300)}`
    );
    check(
      "T2 API orders: order exposes payment method/status/reference/payerPhone + timestamps",
      !!o1?.payment &&
        o1.payment.id === TEST_PAYMENT_ID &&
        o1.payment.status === "AWAITING_CONFIRMATION" &&
        o1.payment.reference === "TESTRA-REF-001" &&
        o1.payment.method === "MANUAL_LIPA_NAMBA" &&
        o1.payment.payerPhone === TEST_PAYER_PHONE &&
        Number(o1.payment.amount) === 23000 &&
        !!o1.createdAt &&
        !!o1.updatedAt &&
        !!o1.payment.createdAt &&
        !!o1.payment.updatedAt,
      `payment=${JSON.stringify(o1?.payment)}`
    );
    check(
      "T2 API orders: order exposes subscription linkage with package name",
      !!o1?.subscriptionId &&
        o1.subscriptionId === TEST_SUB_ID &&
        o1.subscription?.id === TEST_SUB_ID &&
        o1.subscription?.package?.name === TEST_PKG_NAME &&
        o1.subscription?.frequency === "WEEKLY",
      `subscription=${JSON.stringify(o1?.subscription)}`
    );
    check(
      "T2 API orders: every row carries subscription + deliveryZone relations (serializer extended)",
      orders.length > 0 &&
        orders.every(
          (o) =>
            Object.prototype.hasOwnProperty.call(o, "subscription") &&
            Object.prototype.hasOwnProperty.call(o, "deliveryZone")
        ),
      `rows=${orders.length}`
    );

    // 2) Orders search/filter still work.
    const ordersSearch = await http<{ items: { id: string }[] }>(
      "GET",
      `/api/orders?q=${encodeURIComponent(TEST_ORDER_ID)}`,
      adminToken
    );
    check(
      "T2 API orders: search q matches TEST order id",
      ordersSearch.status === 200 &&
        (ordersSearch.json?.data?.items ?? []).some((o) => o.id === TEST_ORDER_ID),
      `status=${ordersSearch.status}`
    );
    const ordersFilter = await http<{ items: { id: string; module: string; status: string }[] }>(
      "GET",
      "/api/orders?module=GROCERY&status=PENDING&q=testra",
      adminToken
    );
    check(
      "T2 API orders: module+status+q filters still work and keep TEST order",
      ordersFilter.status === 200 &&
        (ordersFilter.json?.data?.items ?? []).some(
          (o) => o.id === TEST_ORDER_ID && o.module === "GROCERY" && o.status === "PENDING"
        ),
      `status=${ordersFilter.status}`
    );

    // 3) GET /api/payments carries everything the payment popup needs.
    type PaymentRow = {
      id: string;
      status: string;
      amount: string | number;
      reference: string | null;
      method?: string;
      provider?: string | null;
      payerPhone?: string | null;
      createdAt: string;
      updatedAt?: string;
      paidAt?: string | null;
      failureReason?: string | null;
      user: { name?: string | null; phone: string; email?: string | null };
      order: {
        id: string;
        module: string;
        total: string | number;
        subtotal?: string | number;
        deliveryFee?: string | number;
        status?: string;
        paymentTiming?: string;
        submittedAt?: string | null;
        createdAt?: string;
        updatedAt?: string;
        scheduledFor?: string | null;
        address?: string | null;
        note?: string | null;
        channel?: string;
        orderType?: string | null;
        subscriptionId?: string | null;
        items?: { name: string; quantity: string | number; price?: string | number; unit?: string }[];
        subscription?: { id: string; status?: string; frequency?: string; package?: { name?: string | null } | null } | null;
      };
    };
    const paymentsRes = await http<{ items: PaymentRow[]; meta: { total: number } }>(
      "GET",
      "/api/payments?limit=100",
      adminToken
    );
    check(
      "T2 API payments: GET /api/payments?limit=100 returns 200 paginated list",
      paymentsRes.status === 200 && Array.isArray(paymentsRes.json?.data?.items),
      `status=${paymentsRes.status}`
    );
    const payments = paymentsRes.json?.data?.items ?? [];
    const p1 = payments.find((p) => p.id === TEST_PAYMENT_ID);
    check(
      "T2 API payments: payment exposes amount/method/status/reference/payerPhone/timestamps + customer phone/name/email key",
      !!p1 &&
        p1.status === "AWAITING_CONFIRMATION" &&
        Number(p1.amount) === 23000 &&
        p1.reference === "TESTRA-REF-001" &&
        p1.method === "MANUAL_LIPA_NAMBA" &&
        p1.payerPhone === TEST_PAYER_PHONE &&
        !!p1.createdAt &&
        !!p1.updatedAt &&
        p1.user.name === "TEST Customer RestaurantAdmin" &&
        p1.user.phone === TEST_USER_PHONE &&
        Object.prototype.hasOwnProperty.call(p1.user, "email"),
      `payment=${JSON.stringify(p1)?.slice(0, 300)}`
    );
    const p1Order = p1?.order;
    check(
      "T2 API payments: linked order includes summary, subtotal/deliveryFee, items, note/address, timestamps, subscription",
      !!p1Order &&
        p1Order.id === TEST_ORDER_ID &&
        p1Order.module === "GROCERY" &&
        Number(p1Order.total) === 23000 &&
        Number(p1Order.subtotal) === 20000 &&
        Number(p1Order.deliveryFee) === 3000 &&
        p1Order.status === "PENDING" &&
        p1Order.paymentTiming === "PAY_NOW" &&
        p1Order.address === "TEST 123 Gift Street" &&
        p1Order.note === "TEST note for order detail" &&
        p1Order.channel === "WEB" &&
        p1Order.orderType === "ON_DEMAND" &&
        !!p1Order.createdAt &&
        !!p1Order.updatedAt &&
        !!p1Order.scheduledFor &&
        Array.isArray(p1Order.items) &&
        p1Order.items.length === 2 &&
        p1Order.items?.some((i) => i.name === "TEST Ugali" && Number(i.price) === 8000) &&
        p1Order.subscriptionId === TEST_SUB_ID &&
        p1Order.subscription?.package?.name === TEST_PKG_NAME,
      `order=${JSON.stringify(p1Order)?.slice(0, 400)}`
    );

    // 4) Payments search/filter still work.
    const paymentsFilter = await http<{ items: { id: string; order: { module: string } }[] }>(
      "GET",
      "/api/payments?status=AWAITING_CONFIRMATION&module=GROCERY&q=TESTRA-REF-001",
      adminToken
    );
    check(
      "T2 API payments: status+module+q filters return TEST payment",
      paymentsFilter.status === 200 &&
        (paymentsFilter.json?.data?.items ?? []).some(
          (p) => p.id === TEST_PAYMENT_ID && p.order.module === "GROCERY"
        ),
      `status=${paymentsFilter.status}`
    );

    // 5) Existing actions still work (invoked in-process so notifications hit the stub).
    stubCaptures.length = 0;
    const advance = await orderPatch(TEST_ORDER_ADVANCE_ID, { status: "CONFIRMED" });
    const advanceSend = stubCaptures.find(
      (c) => c.path === "/send" && c.phone === TEST_USER_PHONE
    );
    check(
      "T2 action advance: PATCH /api/orders/{id} moves PENDING->CONFIRMED and notifies customer",
      advance.status === 200 &&
        psqlScalar(`SELECT status FROM "Order" WHERE id = '${TEST_ORDER_ADVANCE_ID}';`) ===
          "CONFIRMED" &&
        !!advanceSend &&
        (advanceSend.text ?? "").includes("sasa: CONFIRMED"),
      `status=${advance.status} error=${advance.json?.error ?? ""}`
    );

    stubCaptures.length = 0;
    const cancel = await orderPatch(TEST_ORDER_CANCEL_ID, { status: "CANCELLED" });
    const cancelSend = stubCaptures.find(
      (c) => c.path === "/send" && c.phone === TEST_USER_PHONE
    );
    check(
      "T2 action cancel: PATCH /api/orders/{id} moves PENDING->CANCELLED and notifies customer",
      cancel.status === 200 &&
        psqlScalar(`SELECT status FROM "Order" WHERE id = '${TEST_ORDER_CANCEL_ID}';`) ===
          "CANCELLED" &&
        !!cancelSend &&
        (cancelSend.text ?? "").includes("sasa: CANCELLED"),
      `status=${cancel.status} error=${cancel.json?.error ?? ""}`
    );

    stubCaptures.length = 0;
    const confirmPay = await paymentConfirm({
      paymentId: TEST_PAYMENT_CONFIRM_ID,
      action: "confirm",
    });
    const confirmOrderState = psqlScalar(
      `SELECT p.status || '|' || o.status || '|' || (CASE WHEN o."submittedAt" IS NULL THEN 'null' ELSE 'set' END) FROM "Payment" p JOIN "Order" o ON o.id = p."orderId" WHERE p.id = '${TEST_PAYMENT_CONFIRM_ID}';`
    );
    const confirmSend = stubCaptures.find(
      (c) => c.path === "/send" && c.phone === TEST_USER_PHONE
    );
    check(
      "T2 action confirm payment: POST /api/payments/confirm confirms payment, confirms order, notifies customer",
      confirmPay.status === 200 &&
        confirmOrderState === "PAID|CONFIRMED|set" &&
        !!confirmSend &&
        (confirmSend.text ?? "").includes(
          `#${TEST_ORDER_CONFIRM_ID.slice(-6).toUpperCase()}`
        ) &&
        (confirmSend.text ?? "").includes("yamethibitishwa"),
      `status=${confirmPay.status} state=${confirmOrderState} error=${confirmPay.json?.error ?? ""}`
    );

    stubCaptures.length = 0;
    const rejectPay = await paymentConfirm({
      paymentId: TEST_PAYMENT_REJECT_ID,
      action: "reject",
    });
    const rejectOrderState = psqlScalar(
      `SELECT p.status || '|' || o.status FROM "Payment" p JOIN "Order" o ON o.id = p."orderId" WHERE p.id = '${TEST_PAYMENT_REJECT_ID}';`
    );
    const rejectSend = stubCaptures.find(
      (c) => c.path === "/send" && c.phone === TEST_USER_PHONE
    );
    check(
      "T2 action reject payment: POST /api/payments/confirm rejects payment and notifies customer",
      rejectPay.status === 200 &&
        rejectOrderState === "FAILED|PENDING" &&
        !!rejectSend &&
        (rejectSend.text ?? "").includes("hayajathibitishwa"),
      `status=${rejectPay.status} state=${rejectOrderState} error=${rejectPay.json?.error ?? ""}`
    );

    // 6) UI source checks for compact lists, detail popups and preserved actions/filters.
    const ordersPageSrc = readFileSync(
      path.join(REPO, "apps/web/app/(admin)/admin/orders/page.tsx"),
      "utf8"
    );
    check(
      "T2 UI source orders: compact table rows open detail modal on click/Enter",
      ordersPageSrc.includes("admin-table admin-compact-table") &&
        ordersPageSrc.includes('data-testid="admin-orders-list"') &&
        ordersPageSrc.includes('data-testid="admin-order-row"') &&
        ordersPageSrc.includes("onClick={() => onSelect(o)}") &&
        ordersPageSrc.includes('data-testid="admin-order-detail-modal"')
    );
    check(
      "T2 UI source orders: modal has complete details (customer, info, timestamps, gift, totals, payment, subscription)",
      [
        "order-customer-details",
        "order-details-info",
        "order-timestamps",
        "order-gift-details",
        "order-totals",
        "order-payment-details",
        "order-subscription-details",
        "order-detail-close",
      ].every((id) => ordersPageSrc.includes(id)) &&
        ordersPageSrc.includes("selected.giftToName") &&
        ordersPageSrc.includes("selected.deliveryFee") &&
        ordersPageSrc.includes("selected.payment.payerPhone")
    );
    check(
      "T2 UI source orders: actions remain wired in row and modal footer + search/status/module filters",
      ordersPageSrc.includes("apiPatch(`/api/orders/${id}`") &&
        ordersPageSrc.includes("onAdvance") &&
        ordersPageSrc.includes("onCancel") &&
        ordersPageSrc.includes("type=\"search\"") &&
        ordersPageSrc.includes("STATUS_FILTERS") &&
        ordersPageSrc.includes("moduleFilter") &&
        ordersPageSrc.includes("needsPayOnDeliveryApproval") &&
        ordersPageSrc.includes("payLaterRequestAwaiting")
    );

    const paymentsPageSrc = readFileSync(
      path.join(REPO, "apps/web/app/(admin)/admin/payments/page.tsx"),
      "utf8"
    );
    check(
      "T2 UI source payments: compact table rows open detail modal on click/Enter",
      paymentsPageSrc.includes("admin-table admin-compact-table") &&
        paymentsPageSrc.includes('data-testid="admin-payments-list"') &&
        paymentsPageSrc.includes('data-testid="admin-payment-row"') &&
        paymentsPageSrc.includes("onClick={() => onSelect(p)}") &&
        paymentsPageSrc.includes('data-testid="admin-payment-detail-modal"')
    );
    check(
      "T2 UI source payments: modal has complete payment/customer/linked-order/items/timestamps",
      [
        "payment-customer-details",
        "payment-details-info",
        "payment-linked-order",
        "payment-order-items",
        "payment-detail-close",
      ].every((id) => paymentsPageSrc.includes(id)) &&
        paymentsPageSrc.includes("selected.payerPhone") &&
        paymentsPageSrc.includes("selected.order.deliveryFee") &&
        paymentsPageSrc.includes("selected.order.subscription")
    );
    check(
      "T2 UI source payments: confirm/reject actions remain wired in row and modal footer + search/filters",
      paymentsPageSrc.includes('apiPost("/api/payments/confirm"') &&
        paymentsPageSrc.includes("onConfirm") &&
        paymentsPageSrc.includes('type="search"') &&
        paymentsPageSrc.includes("STATUS_FILTERS") &&
        paymentsPageSrc.includes("moduleFilter")
    );
    const adminDashboardSrc = readFileSync(
      path.join(REPO, "apps/web/lib/admin-dashboard.ts"),
      "utf8"
    );
    check(
      "T2 helper: paymentMethodLabel maps gateway methods (Lipa Namba/Snippe/QR)",
      adminDashboardSrc.includes("export function paymentMethodLabel") &&
        adminDashboardSrc.includes('"Lipa Namba"') &&
        adminDashboardSrc.includes('"Snippe"')
    );

    // 7) Built bundle markers for compact lists + detail popups.
    const ordersChunks = containerGrepFiles(["admin-orders-list"]).filter((f) =>
      f.includes("admin/orders/page")
    );
    const ordersChunkCheck = ordersChunks.length
      ? chunkContainsAll(ordersChunks, [
          "admin-orders-list",
          "admin-order-row",
          "admin-order-detail-modal",
          "order-customer-details",
          "order-details-info",
          "order-timestamps",
          "order-gift-details",
          "order-totals",
          "order-payment-details",
          "order-subscription-details",
          "order-detail-close",
        ])
      : { ok: false, missing: ["admin-orders-list"] };
    check(
      "T2 bundle orders: built admin orders chunk contains list/row/modal/detail testids",
      ordersChunkCheck.ok,
      `missing=${ordersChunkCheck.missing.join(",")}`
    );
    const paymentsChunks = containerGrepFiles(["admin-payments-list"]).filter((f) =>
      f.includes("admin/payments/page")
    );
    const paymentsChunkCheck = paymentsChunks.length
      ? chunkContainsAll(paymentsChunks, [
          "admin-payments-list",
          "admin-payment-row",
          "admin-payment-detail-modal",
          "payment-customer-details",
          "payment-details-info",
          "payment-linked-order",
          "payment-order-items",
          "payment-detail-close",
        ])
      : { ok: false, missing: ["admin-payments-list"] };
    check(
      "T2 bundle payments: built admin payments chunk contains list/row/modal/detail testids",
      paymentsChunkCheck.ok,
      `missing=${paymentsChunkCheck.missing.join(",")}`
    );

    // 8) Pages respond over live HTTP.
    for (const route of [
      "/admin/orders",
      "/admin/payments",
      "/admin/restaurant/social-orders",
      "/restaurant/social-order/requests",
    ]) {
      const res = await fetch(`${BASE}${route}`);
      check(`page: GET ${route} responds 200`, res.status === 200, `status=${res.status}`);
    }

    // 9) Live DOM verification in headless Chrome (real browser interactions).
    if (CHROME_PATH) {
      console.log("\n== LIVE DOM (headless Chrome) — UI flows ==\n");
      chrome = await launchChrome();
      const adminUser = {
        id: TEST_ADMIN_ID,
        name: "TEST Admin RestaurantAdmin",
        phone: TEST_ADMIN_PHONE,
        role: "ADMIN",
      };
      const customerUser = {
        id: TEST_USER_ID,
        name: "TEST Customer RestaurantAdmin",
        phone: TEST_USER_PHONE,
        role: "CUSTOMER",
      };
      await setBrowserSession(chrome, adminToken, adminUser);

      // ---- Orders: compact table -> detail popup -> close -> search filter ----
      await chrome.send("Page.navigate", { url: `${BASE}/admin/orders` });
      await waitForDom(
        chrome,
        `!!document.querySelector('[data-testid="admin-orders-list"]') && document.querySelectorAll('[data-testid="admin-order-row"]').length > 0`
      );
      const ordersDom = await chrome.evaluate<{
        rows: number;
        hasTestRow: boolean;
        headers: string[];
        hasSearch: boolean;
        hasFilters: boolean;
      }>(`(() => {
        const rows = [...document.querySelectorAll('[data-testid="admin-order-row"]')];
        return {
          rows: rows.length,
          hasTestRow: rows.some((r) => r.getAttribute("data-order-id") === ${JSON.stringify(TEST_ORDER_ID)}),
          headers: [...document.querySelectorAll('[data-testid="admin-orders-list"] th')].map((th) => th.textContent.trim()),
          hasSearch: !!document.querySelector('.admin-order-filters input[type="search"]'),
          hasFilters: document.querySelectorAll(".admin-order-status-chip").length >= 6,
        };
      })()`);
      check(
        "T2 DOM orders: compact table with columns/rows (incl. TEST order), search box and status/module filter chips",
        ordersDom.rows > 0 &&
          ordersDom.hasTestRow &&
          ordersDom.headers.length >= 7 &&
          ordersDom.hasSearch &&
          ordersDom.hasFilters,
        JSON.stringify(ordersDom)
      );

      await chrome.evaluate(`(() => {
        const row = [...document.querySelectorAll('[data-testid="admin-order-row"]')]
          .find((r) => r.getAttribute("data-order-id") === ${JSON.stringify(TEST_ORDER_ID)});
        row.click();
        return true;
      })()`);
      await waitForDom(chrome, `!!document.querySelector('[data-testid="admin-order-detail-modal"]')`);
      const orderModalDom = await chrome.evaluate<{
        text: string;
        ids: Record<string, boolean>;
      }>(`(() => {
        const modal = document.querySelector('[data-testid="admin-order-detail-modal"]');
        const has = (id) => !!modal.querySelector('[data-testid="' + id + '"]');
        return {
          text: modal.innerText,
          ids: {
            customer: has("order-customer-details"),
            info: has("order-details-info"),
            timestamps: has("order-timestamps"),
            gift: has("order-gift-details"),
            totals: has("order-totals"),
            payment: has("order-payment-details"),
            subscription: has("order-subscription-details"),
            close: has("order-detail-close"),
          },
        };
      })()`);
      const allOrderSections = Object.values(orderModalDom.ids).every(Boolean);
      const orderModalText = orderModalDom.text;
      check(
        "T2 DOM orders: clicking a row opens popup with complete customer/items/fees/gift/payment/timestamps/subscription",
        allOrderSections &&
          orderModalText.includes("TEST Customer RestaurantAdmin") &&
          orderModalText.includes(TEST_USER_PHONE) &&
          orderModalText.includes("TEST Ugali") &&
          orderModalText.includes("TEST Maharage") &&
          orderModalText.includes("TZS 8,000") &&
          orderModalText.includes("TZS 3,000") &&
          orderModalText.includes("TZS 20,000") &&
          orderModalText.includes("TZS 23,000") &&
          orderModalText.includes("TEST 123 Gift Street") &&
          orderModalText.includes("TEST note for order detail") &&
          orderModalText.includes("TEST Gift Name") &&
          orderModalText.includes("TESTRA-REF-001") &&
          orderModalText.includes(TEST_PAYER_PHONE) &&
          orderModalText.includes("Lipa Namba") &&
          orderModalText.includes(TEST_PKG_NAME),
        `sections=${JSON.stringify(orderModalDom.ids)} textSample=${orderModalText.slice(0, 400)}`
      );

      await chrome.evaluate(
        `document.querySelector('[data-testid="order-detail-close"]').click(); true`
      );
      await waitForDom(chrome, `!document.querySelector('[data-testid="admin-order-detail-modal"]')`);
      check("T2 DOM orders: closing popup dismisses the modal", true);

      await chrome.evaluate(
        SET_INPUT_JS('.admin-order-filters input[type="search"]', TEST_ORDER_ID)
      );
      await waitForDom(
        chrome,
        `(() => {
          const rows = [...document.querySelectorAll('[data-testid="admin-order-row"]')];
          return rows.length === 1 && rows[0].getAttribute("data-order-id") === ${JSON.stringify(TEST_ORDER_ID)};
        })()`
      );
      check("T2 DOM orders: typing in search filters the compact list live", true);

      // ---- Payments: compact table -> detail popup -> close -> search filter ----
      await chrome.send("Page.navigate", { url: `${BASE}/admin/payments` });
      await waitForDom(
        chrome,
        `!!document.querySelector('[data-testid="admin-payments-list"]') && !!document.querySelector('[data-payment-id="${TEST_PAYMENT_ID}"]')`
      );
      const paymentsDom = await chrome.evaluate<{
        rows: number;
        headers: string[];
        hasSearch: boolean;
        hasFilters: boolean;
      }>(`(() => {
        const rows = [...document.querySelectorAll('[data-testid="admin-payment-row"]')];
        return {
          rows: rows.length,
          headers: [...document.querySelectorAll('[data-testid="admin-payments-list"] th')].map((th) => th.textContent.trim()),
          hasSearch: !!document.querySelector('.admin-order-filters input[type="search"]'),
          hasFilters: document.querySelectorAll(".admin-order-status-chip").length >= 5,
        };
      })()`);
      check(
        "T2 DOM payments: compact table with columns/rows (incl. TEST payment), search box and status/module filter chips",
        paymentsDom.rows > 0 &&
          paymentsDom.headers.length >= 7 &&
          paymentsDom.hasSearch &&
          paymentsDom.hasFilters,
        JSON.stringify(paymentsDom)
      );

      await chrome.evaluate(`(() => {
        const row = document.querySelector('[data-payment-id="${TEST_PAYMENT_ID}"]');
        row.click();
        return true;
      })()`);
      await waitForDom(
        chrome,
        `!!document.querySelector('[data-testid="admin-payment-detail-modal"]')`
      );
      const paymentModalDom = await chrome.evaluate<{
        text: string;
        ids: Record<string, boolean>;
      }>(`(() => {
        const modal = document.querySelector('[data-testid="admin-payment-detail-modal"]');
        const has = (id) => !!modal.querySelector('[data-testid="' + id + '"]');
        return {
          text: modal.innerText,
          ids: {
            customer: has("payment-customer-details"),
            info: has("payment-details-info"),
            order: has("payment-linked-order"),
            items: has("payment-order-items"),
            close: has("payment-detail-close"),
          },
        };
      })()`);
      const allPaymentSections = Object.values(paymentModalDom.ids).every(Boolean);
      const paymentModalText = paymentModalDom.text;
      check(
        "T2 DOM payments: clicking a row opens popup with complete payment/customer/linked-order/items/timestamps",
        allPaymentSections &&
          paymentModalText.includes("TESTRA-REF-001") &&
          paymentModalText.includes("TEST Customer RestaurantAdmin") &&
          paymentModalText.includes(TEST_USER_PHONE) &&
          paymentModalText.includes(TEST_PAYER_PHONE) &&
          paymentModalText.includes("Lipa Namba") &&
          paymentModalText.includes("TZS 23,000") &&
          paymentModalText.includes("TEST Ugali") &&
          paymentModalText.includes("TEST Maharage") &&
          paymentModalText.includes("TEST note for order detail") &&
          paymentModalText.includes(TEST_PKG_NAME),
        `sections=${JSON.stringify(paymentModalDom.ids)} textSample=${paymentModalText.slice(0, 400)}`
      );

      await chrome.evaluate(
        `document.querySelector('[data-testid="payment-detail-close"]').click(); true`
      );
      await waitForDom(
        chrome,
        `!document.querySelector('[data-testid="admin-payment-detail-modal"]')`
      );
      check("T2 DOM payments: closing popup dismisses the modal", true);

      await chrome.evaluate(
        SET_INPUT_JS('.admin-order-filters input[type="search"]', "TESTRA-REF-001")
      );
      await waitForDom(
        chrome,
        `(() => {
          const rows = [...document.querySelectorAll('[data-testid="admin-payment-row"]')];
          return rows.length === 1 && rows[0].getAttribute("data-payment-id") === ${JSON.stringify(TEST_PAYMENT_ID)};
        })()`
      );
      check("T2 DOM payments: typing in search filters the compact list live", true);

      // ---- Social orders: reject modal blocks empty reason; reason display ----
      await chrome.send("Page.navigate", {
        url: `${BASE}/admin/restaurant/social-orders`,
      });
      await waitForDom(
        chrome,
        `[...document.querySelectorAll("table.admin-table tbody tr")].some((r) => r.textContent.includes(${JSON.stringify(TEST_DISH_PENDING)}))`
      );
      await chrome.evaluate(`(() => {
        const row = [...document.querySelectorAll("table.admin-table tbody tr")]
          .find((r) => r.textContent.includes(${JSON.stringify(TEST_DISH_PENDING)}));
        const btn = row.querySelector('[data-testid="social-order-reject"]');
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
      await waitForDom(
        chrome,
        `!!document.querySelector('[data-testid="social-order-reject-modal"]')`
      );
      const rejectModalDom = await chrome.evaluate<{
        hasTextarea: boolean;
        hasConfirm: boolean;
        hasCancel: boolean;
        text: string;
      }>(`(() => {
        const modal = document.querySelector('[data-testid="social-order-reject-modal"]');
        return {
          hasTextarea: !!modal.querySelector('[data-testid="social-order-reject-reason"]'),
          hasConfirm: !!modal.querySelector('[data-testid="social-order-reject-confirm"]'),
          hasCancel: !!modal.querySelector('[data-testid="social-order-reject-cancel"]'),
          text: modal.innerText,
        };
      })()`);
      check(
        "T1 DOM admin: Reject button opens a modal with reason textarea + confirm/cancel",
        rejectModalDom.hasTextarea &&
          rejectModalDom.hasConfirm &&
          rejectModalDom.hasCancel &&
          rejectModalDom.text.includes(TEST_DISH_PENDING),
        JSON.stringify(rejectModalDom).slice(0, 300)
      );

      await chrome.evaluate(
        `document.querySelector('[data-testid="social-order-reject-confirm"]').click(); true`
      );
      await waitForDom(
        chrome,
        `!!document.querySelector('[data-testid="social-order-reject-error"]')`
      );
      const rejectErrorDom = await chrome.evaluate<{ error: string; stillPending: boolean }>(
        `(() => {
          const err = document.querySelector('[data-testid="social-order-reject-error"]');
          return { error: err ? err.textContent.trim() : "", stillPending: !!document.querySelector('[data-testid="social-order-reject-modal"]') };
        })()`
      );
      const pendingDbState = psqlScalar(
        `SELECT status || '|' || coalesce("adminNote",'<null>') FROM "RestaurantCustomOrder" WHERE id = '${TEST_SOCIAL_PENDING_ID}';`
      );
      check(
        "T1 DOM admin: confirming reject with empty reason shows validation error and makes no API change",
        rejectErrorDom.stillPending &&
          /(sababu|reason)/i.test(rejectErrorDom.error) &&
          pendingDbState === "PENDING|<null>",
        `error=${rejectErrorDom.error} db=${pendingDbState}`
      );

      await chrome.evaluate(
        SET_INPUT_JS('[data-testid="social-order-reject-reason"]', "TEST typed reason")
      );
      const typedReason = await chrome.evaluate<string>(
        `document.querySelector('[data-testid="social-order-reject-reason"]').value`
      );
      check(
        "T1 DOM admin: rejection reason textarea accepts typed reason",
        typedReason === "TEST typed reason",
        typedReason
      );
      await chrome.evaluate(
        `document.querySelector('[data-testid="social-order-reject-cancel"]').click(); true`
      );
      await waitForDom(
        chrome,
        `!document.querySelector('[data-testid="social-order-reject-modal"]')`
      );
      const afterCancelDb = psqlScalar(
        `SELECT status || '|' || coalesce("adminNote",'<null>') FROM "RestaurantCustomOrder" WHERE id = '${TEST_SOCIAL_PENDING_ID}';`
      );
      check(
        "T1 DOM admin: cancel closes reject modal without changing order",
        afterCancelDb === "PENDING|<null>",
        afterCancelDb
      );

      await chrome.evaluate(SET_SELECT_JS(".admin-dash select.admin-input", "REJECTED"));
      await waitForDom(
        chrome,
        `(() => {
          const row = [...document.querySelectorAll("table.admin-table tbody tr")]
            .find((r) => r.textContent.includes(${JSON.stringify(TEST_DISH_SW)}));
          const el = row && row.querySelector('[data-testid="social-order-reject-reason-display"]');
          return !!el && el.textContent.includes(${JSON.stringify(TEST_REASON_SW)});
        })()`
      );
      check(
        "T1 DOM admin: REJECTED filter shows the saved reason beside status",
        true
      );

      // ---- Customer view shows rejection reason ----
      await setBrowserSession(chrome, userToken, customerUser);
      await chrome.send("Page.navigate", {
        url: `${BASE}/restaurant/social-order/requests`,
      });
      const rejectReasonText = await waitForDom<string>(
        chrome,
        `(() => {
          const el = document.querySelector('[data-testid="custom-order-reject-reason"]');
          return el ? el.textContent : "";
        })()`
      );
      check(
        "T1 DOM customer: rejected request card displays Reason/Sababu label with admin's reason",
        rejectReasonText.includes(TEST_REASON_SW) &&
          /(Sababu|Reason)/.test(rejectReasonText),
        rejectReasonText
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
        SELECT (SELECT count(*) FROM "RestaurantCustomOrder" WHERE id LIKE 'testra_%')
             + (SELECT count(*) FROM "Order" WHERE id LIKE 'testra_%')
             + (SELECT count(*) FROM "Payment" WHERE id LIKE 'testra_%')
             + (SELECT count(*) FROM "OrderItem" WHERE "orderId" LIKE 'testra_%')
             + (SELECT count(*) FROM "GrocerySubscription" WHERE id LIKE 'testra_%')
             + (SELECT count(*) FROM "GroceryPackage" WHERE id LIKE 'testra_%')
             + (SELECT count(*) FROM "User" WHERE id LIKE 'testra_%' OR phone IN ('${TEST_ADMIN_PHONE}','${TEST_USER_PHONE}','${TEST_USER_EN_PHONE}'));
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
