/**
 * Corrections tests — package "food-ordering" (F1 menu search, F2 remove
 * pay-on-delivery, F3 customer messages to Monana team).
 *
 * Run: WEB_URL=http://127.0.0.1:3000 npx tsx scripts/test-corrections-food-ordering.ts
 *
 * Safety: NEVER sends a real WhatsApp message. The support-message POST/reply
 * route handlers are exercised in-process with BOT_URL pointed at a throwaway
 * stub HTTP server on 127.0.0.1:4599; live web endpoints used are only the
 * ones that do not push notifications (menu, orders, login, support GET).
 *
 * TEST-marked records are created through the HTTP API where possible and
 * removed in a finally block.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import net from "node:net";
import path from "node:path";

const BASE = process.env.WEB_URL ?? "http://localhost:3000";
const REPO = path.resolve(__dirname, "..");
const WEB_CHUNKS = "/app/apps/web/.next/static/chunks";
const STUB_PORT = 4599;
const DB_TUNNEL_NAME = "monana-foodtest-tunnel";
const DB_TUNNEL_PORT = Number(process.env.FOOD_TEST_DB_PORT ?? 15434);

const TEST_ADMIN_ID = "testfood_admin";
const TEST_ADMIN_PHONE = "255700000913";
const TEST_ADMIN_PWD = `TEST-${Math.random().toString(36).slice(2)}-food`;
const TEST_USER_ID = "testfood_user_1";
const TEST_USER_PHONE = "255700000914";
const TEST_GUEST_PHONE = "255700000915";
const TEST_RATE_PHONE = "255700000916";
const TEST_BOT_PHONE = "255700000917";

const TEST_MENU_NAME = "TEST Menu FoodOrdering Search";
const SEARCH_PREFIX = "TESTF1";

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
  check(name, actual === expected, actual === expected ? "" : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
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
// Must be set BEFORE dynamic imports of @monana/db, notifications, route handlers.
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
let stubHits = 0;
let stubServer: Server;

function startStub(): Promise<void> {
  stubServer = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      stubHits++;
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

// ---- cleanup ----
function cleanupTestData(createdMessageIds: string[]) {
  const msgIds = createdMessageIds.filter((id) => /^[a-zA-Z0-9_-]+$/.test(id));
  const extraMsg = msgIds.length
    ? `DELETE FROM "SupportMessage" WHERE id IN (${msgIds.map((id) => `'${id}'`).join(",")});`
    : "";
  psql(`
    ${extraMsg}
    DELETE FROM "SupportMessage" WHERE phone IN ('${TEST_USER_PHONE}','${TEST_GUEST_PHONE}','${TEST_RATE_PHONE}') AND name LIKE 'TEST%';
    DELETE FROM "BotSession" WHERE phone = '${TEST_BOT_PHONE}' OR phone LIKE 'TEST%';
    DELETE FROM "OrderItem" WHERE "orderId" IN (SELECT id FROM "Order" WHERE "userId" LIKE 'testfood%');
    DELETE FROM "Payment" WHERE "orderId" IN (SELECT id FROM "Order" WHERE "userId" LIKE 'testfood%') OR "userId" LIKE 'testfood%';
    DELETE FROM "Order" WHERE "userId" LIKE 'testfood%';
    DELETE FROM "CheckoutIntent" WHERE "userId" LIKE 'testfood%';
    DELETE FROM "MenuItem" WHERE "menuId" IN (SELECT id FROM "Menu" WHERE name = '${TEST_MENU_NAME}');
    DELETE FROM "Menu" WHERE name = '${TEST_MENU_NAME}';
    DELETE FROM "User" WHERE id IN ('${TEST_ADMIN_ID}','${TEST_USER_ID}') OR phone IN ('${TEST_ADMIN_PHONE}','${TEST_USER_PHONE}');
  `);
}

async function main() {
  const createdMessageIds: string[] = [];
  let menuId = "";
  let adminToken = "";
  let userToken = "";
  let userIntentsToTrack: string[] = [];

  await startStub();
  await startDbTunnel();

  try {
    // Remove stale rows from any previous partial run of THIS test only.
    cleanupTestData([]);

    const bcrypt = (await import("bcryptjs")).default;
    const jwt = (await import("jsonwebtoken")).default;
    const adminHash = await bcrypt.hash(TEST_ADMIN_PWD, 10);
    psql(`
      INSERT INTO "User" (id, phone, name, role, password, locale, "createdAt", "updatedAt")
      VALUES ('${TEST_ADMIN_ID}', '${TEST_ADMIN_PHONE}', 'TEST Admin FoodOrdering', 'ADMIN', '${adminHash}', 'en', now(), now());
      INSERT INTO "User" (id, phone, name, role, locale, "createdAt", "updatedAt")
      VALUES ('${TEST_USER_ID}', '${TEST_USER_PHONE}', 'TEST FoodOrdering User', 'CUSTOMER', 'en', now(), now());
    `);

    const login = await http<{ token: string }>("POST", "/api/auth/login", undefined, {
      phone: TEST_ADMIN_PHONE,
      password: TEST_ADMIN_PWD,
    });
    adminToken = login.json?.data?.token ?? "";
    check("setup: TEST admin login via /api/auth/login", !!adminToken, login.json?.error ?? `HTTP ${login.status}`);
    userToken = jwt.sign(
      { sub: TEST_USER_ID, role: "CUSTOMER", phone: TEST_USER_PHONE },
      dotenv.JWT_SECRET,
      { expiresIn: "1h" }
    );

    // Catalog for order tests (grocery: 68 products exist in the production copy).
    const catalog = await api<{
      products: { id: string; name: string; price: string | number; unit?: string; inStock?: boolean }[];
      deliverySlots: { deliveryAt: string }[];
    }>("GET", "/api/grocery/store/on-demand?locale=en");
    const product = catalog.products.find((p) => p.inStock !== false) ?? catalog.products[0];
    const scheduledFor = catalog.deliverySlots?.[0]?.deliveryAt;
    assert(product?.id && scheduledFor, "no grocery product/delivery slot available for TEST orders");

    // ══════════════════════════════════════════════════════════════
    console.log("\n== F1 — food menu search across all meal windows ==\n");
    // ══════════════════════════════════════════════════════════════

    const menu = await api<{ id: string; name: string }>("POST", "/api/restaurant/menu", adminToken, {
      name: TEST_MENU_NAME,
      description: "TEST menu for F1 search verification",
      active: true,
    });
    menuId = menu.id;
    check("F1 setup: TEST menu created with admin token", !!menuId);

    const itemsPayload = [
      {
        menuId,
        name: `${SEARCH_PREFIX} Power Ugali`,
        description: `${SEARCH_PREFIX} breakfast specialty`,
        price: 5000,
        unit: "PIECE",
        mealSlots: ["BREAKFAST"],
        available: true,
      },
      {
        menuId,
        name: `${SEARCH_PREFIX} Rice Pilau`,
        description: `${SEARCH_PREFIX} lunch specialty`,
        price: 6000,
        unit: "PIECE",
        mealSlots: ["LUNCH"],
        available: true,
      },
      {
        menuId,
        name: `${SEARCH_PREFIX} Night Soup`,
        description: `${SEARCH_PREFIX} dinner specialty`,
        price: 7000,
        unit: "PIECE",
        mealSlots: ["DINNER"],
        available: true,
      },
      {
        menuId,
        name: `${SEARCH_PREFIX} All Day Chapati`,
        description: `${SEARCH_PREFIX} cross-window dish`,
        price: 1000,
        unit: "PIECE",
        mealSlots: ["BREAKFAST", "LUNCH", "DINNER"],
        available: true,
      },
    ];
    const createdItems: { id: string; name: string; mealSlots: string[]; description: string }[] = [];
    for (const p of itemsPayload) {
      const it = await api<{ id: string; name: string; mealSlots: string[]; description: string }>(
        "POST",
        "/api/restaurant/menu/items",
        adminToken,
        p
      );
      createdItems.push(it);
    }
    check("F1 setup: 4 TEST menu items created across breakfast/lunch/dinner", createdItems.length === 4);

    const bySlot: Record<string, { id: string; name: string; description: string | null; mealSlots: string[] }[]> = {};
    for (const slot of ["BREAKFAST", "LUNCH", "DINNER"]) {
      bySlot[slot] = await api<
        { id: string; name: string; description: string | null; mealSlots: string[] }[]
      >("GET", `/api/restaurant/menu?slot=${slot}`);
    }
    const names = (slot: string) => bySlot[slot].map((i) => i.name);
    check(
      "F1 API: BREAKFAST window returns breakfast + cross-window dish, not lunch/dinner-only",
      names("BREAKFAST").includes(`${SEARCH_PREFIX} Power Ugali`) &&
        names("BREAKFAST").includes(`${SEARCH_PREFIX} All Day Chapati`) &&
        !names("BREAKFAST").includes(`${SEARCH_PREFIX} Rice Pilau`) &&
        !names("BREAKFAST").includes(`${SEARCH_PREFIX} Night Soup`)
    );
    check(
      "F1 API: LUNCH window returns lunch + cross-window dish only",
      names("LUNCH").includes(`${SEARCH_PREFIX} Rice Pilau`) &&
        names("LUNCH").includes(`${SEARCH_PREFIX} All Day Chapati`) &&
        !names("LUNCH").includes(`${SEARCH_PREFIX} Power Ugali`) &&
        !names("LUNCH").includes(`${SEARCH_PREFIX} Night Soup`)
    );
    check(
      "F1 API: DINNER window returns dinner + cross-window dish only",
      names("DINNER").includes(`${SEARCH_PREFIX} Night Soup`) &&
        names("DINNER").includes(`${SEARCH_PREFIX} All Day Chapati`) &&
        !names("DINNER").includes(`${SEARCH_PREFIX} Power Ugali`) &&
        !names("DINNER").includes(`${SEARCH_PREFIX} Rice Pilau`)
    );
    const allHaveSlots = [...bySlot.BREAKFAST, ...bySlot.LUNCH, ...bySlot.DINNER].every(
      (i) => Array.isArray(i.mealSlots) && i.mealSlots.length > 0
    );
    check("F1 API: each item carries mealSlots for cross-window grouping", allHaveSlots);

    // Replicate the exact UI matching rule (name OR description, case-insensitive) over
    // all three windows and dedupe by id while unioning mealSlots.
    const merged = new Map<string, { name: string; description: string | null; mealSlots: Set<string> }>();
    for (const slot of ["BREAKFAST", "LUNCH", "DINNER"]) {
      for (const item of bySlot[slot]) {
        if (!item.name.startsWith(SEARCH_PREFIX) && !(item.description ?? "").includes(SEARCH_PREFIX)) continue;
        const slots = new Set<string>(item.mealSlots?.length ? item.mealSlots : [slot]);
        slots.add(slot);
        const prev = merged.get(item.id);
        if (prev) prev.mealSlots.forEach((s) => slots.add(s));
        merged.set(item.id, { name: item.name, description: item.description, mealSlots: slots });
      }
    }
    const filterQuery = (q: string) => {
      const lower = q.trim().toLowerCase();
      return [...merged.entries()].filter(
        ([, it]) =>
          it.name.toLowerCase().includes(lower) ||
          (it.description ?? "").toLowerCase().includes(lower)
      );
    };
    const q1 = filterQuery("power ugali");
    check(
      "F1 filter: query by dish name matches only that dish",
      q1.length === 1 && q1[0][1].name === `${SEARCH_PREFIX} Power Ugali` && q1[0][1].mealSlots.has("BREAKFAST")
    );
    const q2 = filterQuery("lunch specialty");
    check(
      "F1 filter: query by description matches the right dish",
      q2.length === 1 && q2[0][1].name === `${SEARCH_PREFIX} Rice Pilau`
    );
    const q3 = filterQuery("all day chapati");
    check(
      "F1 cross-window search: matching dish lists all 3 windows",
      q3.length === 1 && ["BREAKFAST", "LUNCH", "DINNER"].every((s) => q3[0][1].mealSlots.has(s))
    );
    const q4 = filterQuery("zzz-no-such-dish-999");
    check("F1 filter: non-matching query returns zero results", q4.length === 0);

    // SSR markers on all three restaurant views.
    for (const route of ["/restaurant/menu", "/restaurant", "/restaurant/slots"]) {
      const res = await fetch(`${BASE}${route}`);
      const html = await res.text();
      check(
        `F1 UI marker: ${route} SSR HTML has data-testid="menu-search"`,
        res.status === 200 && html.includes('data-testid="menu-search"')
      );
    }
    const menuHtml = await (await fetch(`${BASE}/restaurant/menu`)).text();
    check(
      "F1 UI copy: menu SSR HTML contains bilingual search placeholder (EN/SW present in bundle/i18n)",
      menuHtml.includes("Search dishes") || menuHtml.includes("Tafuta chakula")
    );
    const f1Chunks = containerGrepFiles(["menu-search-empty"]);
    check(
      "F1 bundle: built menu chunk contains menu-search-empty state",
      f1Chunks.some((f) => f.includes("restaurant/menu/page"))
    );
    const crossChunks = containerGrepFiles(["menu-search-results"]);
    check(
      "F1 bundle: cross-window search component built into /restaurant and /restaurant/slots chunks",
      crossChunks.some((f) => f.includes("restaurant/page")) &&
        crossChunks.some((f) => f.includes("restaurant/slots/page"))
    );
    // Bilingual keys in source.
    const webI18nSrc = readFileSync(path.join(REPO, "apps/web/lib/i18n-messages.ts"), "utf8");
    check(
      "F1 i18n: search copy has EN + SW twins (menuSearchPlaceholder/menuSearchAcrossPlaceholder)",
      /menuSearchPlaceholder:\s*\{\s*en:\s*"Search dishes…",\s*sw:\s*"Tafuta chakula…"/.test(webI18nSrc) &&
        /menuSearchAcrossPlaceholder:\s*\{\s*en:\s*"Search all dishes/.test(webI18nSrc) &&
        /sw:\s*"Tafuta vyakula vyote/.test(webI18nSrc)
    );
    const dishSearchSrc = readFileSync(
      path.join(REPO, "apps/web/components/customer/RestaurantDishSearch.tsx"),
      "utf8"
    );
    check(
      "F1 deep-link: cross-window results link to /restaurant/menu?slot=<SLOT>&q=<term>",
      dishSearchSrc.includes("/restaurant/menu?slot=${slot}&q=${encodeURIComponent(")
    );
    const menuViewSrc = readFileSync(
      path.join(REPO, "apps/web/components/customer/RestaurantMenuView.tsx"),
      "utf8"
    );
    check(
      "F1 deep-link: menu view reads ?slot= and ?q= from URL",
      /search\??\.get\("q"\)/.test(menuViewSrc) && /search\??\.get\("slot"\)/.test(menuViewSrc)
    );

    // ══════════════════════════════════════════════════════════════
    console.log("\n== F2 — remove pay-on-delivery from all services ==\n");
    // ══════════════════════════════════════════════════════════════

    // 1) API must reject PAY_ON_DELIVERY for new orders.
    const podRes = await http<unknown>("POST", "/api/orders", userToken, {
      userId: TEST_USER_ID,
      module: "GROCERY",
      items: [{ productId: product.id, quantity: 1 }],
      address: "TEST Street 1, Dar",
      note: "TEST pod rejection order",
      scheduledFor,
      paymentTiming: "PAY_ON_DELIVERY",
    });
    check(
      "F2 API: POST /api/orders with paymentTiming=PAY_ON_DELIVERY is rejected (400)",
      podRes.status === 400 && /pay on delivery is no longer available/i.test(podRes.json?.error ?? ""),
      `status=${podRes.status} error=${podRes.json?.error ?? ""}`
    );
    const intentCountAfterPod = Number(
      psqlScalar(`SELECT count(*) FROM "CheckoutIntent" WHERE "userId" = '${TEST_USER_ID}';`)
    );
    eq("F2 API: rejected POD request created no CheckoutIntent row", intentCountAfterPod, 0);

    // 2) PAY_NOW still works and produces a checkout intent (no order until paid).
    const payRes = await http<{ id: string; kind: string; status: string; total: number | string }>(
      "POST",
      "/api/orders",
      userToken,
      {
        userId: TEST_USER_ID,
        module: "GROCERY",
        items: [{ productId: product.id, quantity: 1 }],
        address: "TEST Street 1, Dar",
        note: "TEST pay now intent",
        scheduledFor,
        paymentTiming: "PAY_NOW",
      }
    );
    check(
      "F2 API: POST /api/orders with PAY_NOW returns 201 checkout intent AWAITING_PAYMENT",
      payRes.status === 201 &&
        payRes.json?.success === true &&
        payRes.json.data?.kind === "CHECKOUT_INTENT" &&
        payRes.json.data?.status === "AWAITING_PAYMENT",
      `status=${payRes.status} error=${payRes.json?.error ?? ""}`
    );
    const payIntentId = payRes.json?.data?.id ?? "";
    if (payIntentId) userIntentsToTrack.push(payIntentId);
    const payloadJson = podRes ? "" : "";
    void payloadJson;
    const dbIntentPayload = psqlScalar(
      `SELECT payload::text FROM "CheckoutIntent" WHERE id = '${payIntentId.replace(/'/g, "''")}';`
    );
    check(
      "F2 DB: PAY_NOW CheckoutIntent payload contains no PAY_ON_DELIVERY",
      !!dbIntentPayload && !dbIntentPayload.includes("PAY_ON_DELIVERY")
    );

    // 3) Customer checkout UI source checks.
    const checkoutSrc = readFileSync(
      path.join(REPO, "apps/web/components/customer/OrderCheckoutForm.tsx"),
      "utf8"
    );
    check(
      "F2 checkout UI: only PAY_NOW radio remains; no PAY_ON_DELIVERY option/state",
      checkoutSrc.includes('value="PAY_NOW"') &&
        !checkoutSrc.includes("PAY_ON_DELIVERY") &&
        !checkoutSrc.includes("paymentTimingLater") &&
        !checkoutSrc.includes("payOnDeliveryNote")
    );
    const pkgBuySrc = readFileSync(
      path.join(REPO, "apps/web/components/customer/PackageBuyView.tsx"),
      "utf8"
    );
    check(
      "F2 package buy UI: PAY_NOW only, no PAY_ON_DELIVERY",
      pkgBuySrc.includes('paymentTiming: "PAY_NOW"') && !pkgBuySrc.includes("PAY_ON_DELIVERY")
    );
    const checkoutChunkFiles = containerGrepFiles(["checkout-payment-timing__option"]);
    const checkoutChunkHasPod = spawnSync(
      "docker",
      [
        "compose",
        "exec",
        "-T",
        "web",
        "sh",
        "-c",
        `grep -lF "PAY_ON_DELIVERY" ${checkoutChunkFiles.map((f) => `'${f}'`).join(" ") || true}`,
      ],
      { cwd: REPO, encoding: "utf8" }
    ).stdout.trim();
    check(
      "F2 bundle: built checkout/package-buy chunks contain PAY_NOW but not PAY_ON_DELIVERY",
      checkoutChunkFiles.length >= 2 && checkoutChunkHasPod === ""
    );

    // 4) Admin UI no longer exposes POD approve/reject actions.
    const adminOrdersSrc = readFileSync(
      path.join(REPO, "apps/web/app/(admin)/admin/orders/page.tsx"),
      "utf8"
    );
    check(
      "F2 admin orders: approve-request/reject-request handlers removed from UI",
      !adminOrdersSrc.includes("approve-request") &&
        !adminOrdersSrc.includes("reject-request") &&
        !adminOrdersSrc.includes("onApproveRequest") &&
        !adminOrdersSrc.includes("onRejectRequest")
    );
    const adminPaymentsSrc = readFileSync(
      path.join(REPO, "apps/web/app/(admin)/admin/payments/page.tsx"),
      "utf8"
    );
    check(
      "F2 admin payments: POD-specific confirm/reject prompts removed",
      !adminPaymentsSrc.includes("confirmPayOnDeliveryPrompt") &&
        !adminPaymentsSrc.includes("rejectPayOnDeliveryPrompt")
    );
    check(
      "F2 admin bundle: no approve-request/reject-request/POD prompt markers in admin chunks",
      containerGrepFiles(["approve-request"]).length === 0 &&
        containerGrepFiles(["reject-request"]).length === 0 &&
        containerGrepFiles(["confirmPayOnDeliveryPrompt"]).length === 0 &&
        containerGrepFiles(["rejectPayOnDeliveryPrompt"]).length === 0
    );
    const adminOrdersSrcCheck = adminOrdersSrc.includes("needsPayOnDeliveryApproval");
    check(
      "F2 admin: legacy POD rows keep display-only badge (no action buttons)",
      adminOrdersSrcCheck && adminOrdersSrc.includes("payLaterRequestAwaiting")
    );

    // 5) Customer legacy order views still compile/handle legacy POD read-only.
    const detailSrc = readFileSync(
      path.join(REPO, "apps/web/components/customer/OrderDetailView.tsx"),
      "utf8"
    );
    check(
      "F2 customer order detail: legacy POD order hides pay link and POD action handlers removed",
      detailSrc.includes('order.paymentTiming !== "PAY_ON_DELIVERY"') &&
        !detailSrc.includes("onCancelRejected") &&
        !detailSrc.includes("showCancelRejected") &&
        !detailSrc.includes("paymentOnDelivery")
    );
    const paymentViewSrc = readFileSync(
      path.join(REPO, "apps/web/components/customer/OrderPaymentView.tsx"),
      "utf8"
    );
    check(
      "F2 customer payment view: pay-on-delivery wait branch removed",
      !paymentViewSrc.includes("payOnDeliveryWaitTitle") &&
        !paymentViewSrc.includes("isWaitingForDeliveryBeforePayment")
    );
    const ordersListSrc = readFileSync(
      path.join(REPO, "apps/web/components/customer/CustomerOrdersList.tsx"),
      "utf8"
    );
    check(
      "F2 customer orders list: legacy POD cannot be pay-now-actionable",
      ordersListSrc.includes('if (o.paymentTiming === "PAY_ON_DELIVERY") return false;')
    );

    // 6) Copy keys removed from web i18n (EN/SW dictionary entries gone).
    const removedWebKeys = [
      "paymentTimingLater",
      "payOnDeliveryNote",
      "checkoutPayLaterCreated",
      "checkoutPayLaterRequestSent",
      "sendPayLaterRequest",
      "payOnDeliveryWaitTitle",
      "payOnDeliveryWaitHint",
      "paymentOnDelivery",
      "orderAwaitingApproval",
      "orderApprovedPayLater",
      "orderRejectedPayLater",
      "requestPaymentTitle",
    ];
    const stillPresentWeb = removedWebKeys.filter((k) =>
      new RegExp(`\\b${k}\\s*:`).test(webI18nSrc)
    );
    check("F2 web copy: POD keys removed from i18n-messages.ts", stillPresentWeb.length === 0, stillPresentWeb.join(","));
    check(
      "F2 web copy: paymentAfterConfirm updated to pay-now/no-POD in EN+SW",
      /paymentAfterConfirm:\s*\{\s*en:\s*"Pay now with mobile money before delivery\. No pay on delivery\."/.test(webI18nSrc) &&
        /sw:\s*"Lipa sasa kwa mobile money kabla ya mzigo\. Hakuna kulipia ukifika\."/.test(webI18nSrc)
    );
    const adminI18nSrc = readFileSync(path.join(REPO, "apps/web/lib/admin-i18n.ts"), "utf8");
    check(
      "F2 admin copy: POD approve/reject prompts removed from admin-i18n.ts",
      !/\bconfirmPayOnDeliveryPrompt\s*:/.test(adminI18nSrc) &&
        !/\brejectPayOnDeliveryPrompt\s*:/.test(adminI18nSrc) &&
        !/\bapprovePayLaterRequestPrompt\s*:/.test(adminI18nSrc) &&
        !/\brejectPayLaterRequestPrompt\s*:/.test(adminI18nSrc)
    );

    // 7) Bot copy + flow.
    const botMsgSrc = readFileSync(path.join(REPO, "packages/i18n/bot-messages.ts"), "utf8");
    const removedBotKeys = ["paymentTimingPrompt", "payLaterPlaced", "payDeliveryChoose"];
    const presentBotKeys = removedBotKeys.filter((k) => new RegExp(`\\b${k}\\s*:`).test(botMsgSrc));
    check(
      "F2 bot copy: paymentTimingPrompt/payLaterPlaced/payDeliveryChoose removed (EN+SW type+dictionary)",
      presentBotKeys.length === 0,
      presentBotKeys.join(",")
    );
    check(
      "F2 bot copy: no pay-on-delivery option wording left in EN/SW dictionaries",
      !/Lipa\s*ukifika.*admin/i.test(botMsgSrc) && !/pay on delivery.*admin/i.test(botMsgSrc)
    );
    const botHandlerSrc = readFileSync(path.join(REPO, "apps/bot/src/handlers/order.handler.ts"), "utf8");
    check(
      "F2 bot handler: handlePayDeliveryOrder/handleChoosingPayOrder/pay-later path removed; PAY_NOW helper present",
      !botHandlerSrc.includes("handlePayDeliveryOrder") &&
        !botHandlerSrc.includes("handleChoosingPayOrder") &&
        botHandlerSrc.includes("submitOrderPayNow") &&
        botHandlerSrc.includes('paymentTiming: "PAY_NOW"')
    );
    const botApiSrc = readFileSync(path.join(REPO, "apps/bot/src/services/api.service.ts"), "utf8");
    check(
      "F2 bot api service: createOrder paymentTiming type is PAY_NOW only",
      /paymentTiming\?: "PAY_NOW";/.test(botApiSrc) && !botApiSrc.includes('"PAY_ON_DELIVERY"')
    );
    const botChunkHasPod = spawnSync(
      "docker",
      [
        "compose",
        "exec",
        "-T",
        "bot",
        "sh",
        "-c",
        'grep -rlF "PAY_ON_DELIVERY" /app/apps/bot/dist 2>/dev/null || true',
      ],
      { cwd: REPO, encoding: "utf8" }
    ).stdout.trim();
    check(
      "F2 bot bundle: compiled bot runtime (apps/bot/dist) has no PAY_ON_DELIVERY path (legacy helper in packages/utils excluded by design)",
      botChunkHasPod === ""
    );

    // 8) In-process bot order flow: extra details -> payment flow straight away,
    //    and the outgoing createOrder payload is PAY_NOW.
    const botApi = await import("../apps/bot/src/services/api.service");
    const session = await import("../apps/bot/src/services/session.service");
    const { handleMessage } = await import("../apps/bot/src/handlers/order.handler");
    const { botMessage } = await import("@monana/i18n");

    const lastReplies: string[] = [];
    const replyCollector = async (text: string) => {
      lastReplies.push(text);
    };
    async function drive(text: string, phone = TEST_BOT_PHONE) {
      lastReplies.length = 0;
      await handleMessage({ from: `${phone}@s.whatsapp.net`, phone, text }, replyCollector);
    }

    const createOrderCalls: Record<string, unknown>[] = [];
    const realCreateOrder = botApi.api.createOrder.bind(botApi.api);
    (botApi.api as unknown as Record<string, unknown>).createOrder = async (body: Record<string, unknown>) => {
      createOrderCalls.push(body);
      return realCreateOrder(body as Parameters<typeof realCreateOrder>[0]);
    };
    try {
      const botCatalog = await botApi.api.getOnDemandCatalog();
      const botProduct = botCatalog.products.find((p) => p.inStock !== false) ?? botCatalog.products[0];
      const botSlot = botCatalog.deliverySlots?.[0]?.deliveryAt;
      assert(botProduct?.id && botSlot, "bot catalog lacks product/slot");

      session.patchSession(TEST_BOT_PHONE, "ASK_EXTRA_DETAILS", {
        locale: "sw",
        userId: TEST_USER_ID,
        token: userToken,
        userName: "TEST FoodOrdering User",
        module: "GROCERY",
        cart: [
          {
            productId: botProduct.id,
            name: botProduct.name,
            price: Number(botProduct.price),
            quantity: 1,
            unit: botProduct.unit,
          },
        ],
        scheduledFor: botSlot,
        address: "TEST Street Bot 1",
      });
      await drive("TEST gate ya bluu");
      const st = session.getSession(TEST_BOT_PHONE);
      const expectedPrompt = botMessage("sw", "payChoosePhone", { phone: TEST_BOT_PHONE });
      check(
        "F2 bot flow: extra details goes straight into payment flow (CHOOSING_PAY_PHONE prompt, no pay-later option)",
        st.state === "CHOOSING_PAY_PHONE" &&
          lastReplies.some((r) => r.includes(expectedPrompt)) &&
          !lastReplies.some((r) => /lipa ukifika|pay on delivery|malipo baadaye/i.test(r)),
        `state=${st.state}`
      );
      const body0 = createOrderCalls[0] ?? {};
      check(
        "F2 bot flow: createOrder payload uses paymentTiming=PAY_NOW",
        body0.paymentTiming === "PAY_NOW",
        `paymentTiming=${String(body0.paymentTiming)}`
      );
      const botIntentId = String(st.data.intentId ?? "");
      if (botIntentId) userIntentsToTrack.push(botIntentId);
      check("F2 bot flow: a checkout intent id is parked on the session", !!botIntentId);
      const botIntentPayload = botIntentId
        ? psqlScalar(`SELECT payload::text FROM "CheckoutIntent" WHERE id = '${botIntentId.replace(/'/g, "''")}';`)
        : "";
      check(
        "F2 bot flow: DB CheckoutIntent payload has no PAY_ON_DELIVERY",
        !!botIntentPayload && !botIntentPayload.includes("PAY_ON_DELIVERY")
      );

      // Legacy sessions parked in ASK_PAYMENT_TIMING must still finish PAY_NOW (never create POD).
      session.patchSession(TEST_BOT_PHONE, "ASK_PAYMENT_TIMING", {
        locale: "sw",
        userId: TEST_USER_ID,
        token: userToken,
        userName: "TEST FoodOrdering User",
        module: "GROCERY",
        cart: [
          {
            productId: botProduct.id,
            name: botProduct.name,
            price: Number(botProduct.price),
            quantity: 1,
            unit: botProduct.unit,
          },
        ],
        scheduledFor: botSlot,
        address: "TEST Street Bot 2",
        note: "TEST legacy session note",
      });
      createOrderCalls.length = 0;
      await drive("2");
      const st2 = session.getSession(TEST_BOT_PHONE);
      const body1 = createOrderCalls[0] ?? {};
      check(
        "F2 bot legacy ASK_PAYMENT_TIMING: '2' still completes as PAY_NOW checkout intent, not pay-later",
        st2.state === "CHOOSING_PAY_PHONE" &&
          body1.paymentTiming === "PAY_NOW" &&
          !!st2.data.intentId &&
          !st2.data.orderId,
        `state=${st2.state} paymentTiming=${String(body1.paymentTiming)}`
      );
      if (st2.data.intentId) userIntentsToTrack.push(st2.data.intentId);
      const legacyIntentPayload = st2.data.intentId
        ? psqlScalar(
            `SELECT payload::text FROM "CheckoutIntent" WHERE id = '${String(st2.data.intentId).replace(/'/g, "''")}';`
          )
        : "";
      check(
        "F2 bot legacy session: resulting CheckoutIntent payload has no PAY_ON_DELIVERY",
        !!legacyIntentPayload && !legacyIntentPayload.includes("PAY_ON_DELIVERY")
      );
    } finally {
      (botApi.api as unknown as Record<string, unknown>).createOrder = realCreateOrder;
      session.clearSession(TEST_BOT_PHONE);
    }

    // Legacy helper safety: order-payment utils kept, no new flow produces POD.
    const orderPaymentSrc = readFileSync(path.join(REPO, "packages/utils/order-payment.ts"), "utf8");
    check(
      "F2 helper safety: legacy isPayOnDeliveryOrder helpers kept in packages/utils/order-payment.ts",
      orderPaymentSrc.includes("export function isPayOnDeliveryOrder")
    );

    // ══════════════════════════════════════════════════════════════
    console.log("\n== F3 — customer messages to Monana team ==\n");
    // ══════════════════════════════════════════════════════════════

    // Import the real Next route handlers in-process so notifications hit our stub
    // transport (never the live bot/WhatsApp bridge).
    const supportRoute = await import("../apps/web/app/api/support/messages/route");
    const replyRoute = await import("../apps/web/app/api/support/messages/[id]/reply/route");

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
    const supportPost = (body: unknown, token?: string) =>
      invoke(
        supportRoute.POST,
        new Request("http://localhost/api/support/messages", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(body),
        })
      );
    const supportGet = (query: string, token?: string) =>
      invoke(
        supportRoute.GET,
        new Request(`http://localhost/api/support/messages${query}`, {
          method: "GET",
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        })
      );
    const replyPost = (id: string, body: unknown, token?: string) =>
      invoke(
        replyRoute.POST as unknown as (req: Request, ctx?: unknown) => Promise<Response>,
        new Request(`http://localhost/api/support/messages/${id}/reply`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ id }) }
      );

    // F3.1 validation: guest without phone => 422, nothing persisted.
    const badGuest = await supportPost({ name: "TEST F3 NoPhone", message: "TEST should fail no phone" });
    check(
      "F3 API: guest message without phone is rejected (422)",
      badGuest.status === 422 && !!badGuest.json?.error,
      `status=${badGuest.status} error=${badGuest.json?.error ?? ""}`
    );

    // F3.2 guest message with local phone format => normalized, persisted OPEN, admin alerted through stub.
    stubCaptures.length = 0;
    stubMode = "ok";
    const guestMsgRes = await supportPost({
      name: "TEST F3 Guest",
      phone: "0700 000 915",
      message: "TEST guest question about my order",
    });
    const guestMsg = (guestMsgRes.json?.data ?? {}) as {
      id?: string;
      phone?: string;
      name?: string;
      status?: string;
      message?: string;
      reply?: string | null;
      userId?: string | null;
    };
    if (guestMsg.id) createdMessageIds.push(guestMsg.id);
    check(
      "F3 API: guest POST creates OPEN message with normalized phone 255700000915",
      guestMsgRes.status === 201 &&
        guestMsgRes.json?.success === true &&
        guestMsg.status === "OPEN" &&
        guestMsg.phone === TEST_GUEST_PHONE &&
        guestMsg.name === "TEST F3 Guest" &&
        !!guestMsg.id,
      `status=${guestMsgRes.status} error=${guestMsgRes.json?.error ?? ""}`
    );
    check(
      "F3 notify: admin WhatsApp alert sent via /send to configured admin MSISDN with message text",
      stubCaptures.some(
        (c) =>
          c.path === "/send" &&
          /^255\d{9}$/.test(c.phone ?? "") &&
          (c.text ?? "").includes("TEST guest question about my order") &&
          (c.text ?? "").includes("/admin/messages")
      )
    );

    // F3.3 guest lookup by phone returns only that phone's messages.
    const lookup = await supportGet(`?phone=${encodeURIComponent("0700 000 915")}`);
    const lookupItems = Array.isArray(lookup.json?.data) ? (lookup.json?.data as { id: string; message: string }[]) : [];
    check(
      "F3 API: GET ?phone returns that phone's message (no auth needed for guest lookup)",
      lookup.status === 200 && lookupItems.some((m) => m.id === guestMsg.id)
    );
    const otherLookup = await supportGet(`?phone=${encodeURIComponent("0700 000 999")}`);
    const otherItems = Array.isArray(otherLookup.json?.data) ? (otherLookup.json?.data as { id: string }[]) : [];
    check(
      "F3 API: GET ?phone for a different phone does not leak this message",
      otherLookup.status === 200 && !otherItems.some((m) => m.id === guestMsg.id)
    );
    const noPhoneLookup = await supportGet("");
    check("F3 API: GET without phone (unauthenticated) is rejected (400)", noPhoneLookup.status === 400);

    // F3.4 logged-in customer: phone auto-filled, message linked to userId, GET without phone returns own.
    const authMsgRes = await supportPost(
      { name: "TEST FoodOrdering User", message: "TEST logged-in request for Monana team" },
      userToken
    );
    const authMsg = (authMsgRes.json?.data ?? {}) as {
      id?: string;
      userId?: string | null;
      phone?: string;
      name?: string;
      status?: string;
    };
    if (authMsg.id) createdMessageIds.push(authMsg.id);
    check(
      "F3 API: logged-in POST derives phone/name from account and links userId",
      authMsgRes.status === 201 &&
        authMsg.userId === TEST_USER_ID &&
        authMsg.phone === TEST_USER_PHONE &&
        authMsg.status === "OPEN",
      `status=${authMsgRes.status} error=${authMsgRes.json?.error ?? ""}`
    );
    const authLookup = await supportGet("", userToken);
    const authItems = Array.isArray(authLookup.json?.data) ? (authLookup.json?.data as { id: string }[]) : [];
    check(
      "F3 API: logged-in GET without phone returns own messages",
      authLookup.status === 200 && authItems.some((m) => m.id === authMsg.id)
    );

    // F3.5 rate limit: max 5 messages per phone per hour => 6th is 429.
    stubMode = "ok";
    const rateIds: string[] = [];
    let rateOk = 0;
    for (let i = 1; i <= 5; i++) {
      const r = await supportPost({
        name: "TEST F3 Rate",
        phone: TEST_RATE_PHONE,
        message: `TEST rate limit message ${i}`,
      });
      if (r.status === 201) {
        rateOk++;
        const id = (r.json?.data as { id?: string })?.id;
        if (id) {
          rateIds.push(id);
          createdMessageIds.push(id);
        }
      } else {
        console.log(`    rate send ${i} unexpected status ${r.status}: ${r.json?.error ?? ""}`);
      }
    }
    const sixth = await supportPost({
      name: "TEST F3 Rate",
      phone: TEST_RATE_PHONE,
      message: "TEST rate limit message 6",
    });
    if (sixth.json?.data && (sixth.json.data as { id?: string }).id) {
      createdMessageIds.push((sixth.json.data as { id: string }).id);
    }
    check(
      "F3 API: rate limit allows 5 messages/hour then returns 429 on 6th",
      rateOk === 5 && sixth.status === 429 && /ujumbe mwingi/i.test(sixth.json?.error ?? ""),
      `ok=${rateOk} sixth=${sixth.status} error=${sixth.json?.error ?? ""}`
    );
    const rateCount = Number(
      psqlScalar(
        `SELECT count(*) FROM "SupportMessage" WHERE phone = '${TEST_RATE_PHONE}' AND message LIKE 'TEST rate limit message%';`
      )
    );
    eq("F3 DB: rate-limited 6th message was not persisted (5 rows)", rateCount, 5);

    // F3.6 admin inbox auth + list + status filter.
    const adminListUnauth = await supportGet("?scope=admin");
    check("F3 API: GET ?scope=admin without admin token is forbidden (403)", adminListUnauth.status === 403);
    const adminOpen = await supportGet("?scope=admin&status=OPEN", adminToken);
    const adminOpenItems = Array.isArray((adminOpen.json?.data as { items?: unknown[] })?.items)
      ? ((adminOpen.json?.data as { items: { id: string; status: string }[] }).items)
      : [];
    check(
      "F3 API: admin inbox lists OPEN customer messages including our TEST message",
      adminOpen.status === 200 &&
        adminOpenItems.some((m) => m.id === guestMsg.id && m.status === "OPEN") &&
        adminOpenItems.every((m) => m.status === "OPEN")
    );
    const liveAdminList = await http<{ items: { id: string; status: string }[] }>(
      "GET",
      "/api/support/messages?scope=admin&status=OPEN",
      adminToken
    );
    check(
      "F3 live web route: GET /api/support/messages?scope=admin sees the persisted TEST message",
      liveAdminList.status === 200 &&
        (liveAdminList.json?.data?.items ?? []).some((m) => m.id === guestMsg.id)
    );

    // F3.7 reply: admin replies -> reply persisted, status ANSWERED, WhatsApp stub receives reply.
    const replyUnauth = await replyPost(guestMsg.id ?? "missing", { reply: "TEST reply" });
    check("F3 API: reply without admin token is forbidden (403)", replyUnauth.status === 403);
    const replyMissing = await replyPost("testfood_missing_id", { reply: "TEST reply" }, adminToken);
    check("F3 API: reply for unknown message returns 404", replyMissing.status === 404);

    stubMode = "ok";
    stubCaptures.length = 0;
    const replyRes = await replyPost(
      guestMsg.id ?? "",
      { reply: "TEST Monana team reply to guest" },
      adminToken
    );
    const replyData = (replyRes.json?.data ?? {}) as {
      id?: string;
      status?: string;
      reply?: string;
      repliedAt?: string | null;
      whatsappDelivered?: boolean;
    };
    check(
      "F3 API: admin reply stores reply, flips status to ANSWERED, sets repliedAt, reports WhatsApp delivered",
      replyRes.status === 200 &&
        replyData.id === guestMsg.id &&
        replyData.status === "ANSWERED" &&
        replyData.reply === "TEST Monana team reply to guest" &&
        !!replyData.repliedAt &&
        replyData.whatsappDelivered === true,
      `status=${replyRes.status} delivered=${String(replyData.whatsappDelivered)} error=${replyRes.json?.error ?? ""}`
    );
    const replySend = [...stubCaptures].reverse().find((c) => c.path === "/send" && c.phone === TEST_GUEST_PHONE);
    check(
      "F3 notify: reply WhatsApp call goes to normalized customer phone with reply text + shared-secret header",
      !!replySend &&
        (replySend.text ?? "").includes("TEST Monana team reply to guest") &&
        !!replySend.headers["x-bot-shared-secret"]
    );
    const dbReply = psqlScalar(
      `SELECT status || '|' || coalesce(reply,'') || '|' || (CASE WHEN "repliedAt" IS NULL THEN 'null' ELSE 'set' END) FROM "SupportMessage" WHERE id = '${String(guestMsg.id).replace(/'/g, "''")}';`
    );
    check(
      "F3 DB: SupportMessage row has status ANSWERED, reply saved, repliedAt set",
      dbReply === "ANSWERED|TEST Monana team reply to guest|set",
      dbReply
    );
    // Customer sees reply through guest lookup and live route.
    const lookupAfter = await supportGet(`?phone=${TEST_GUEST_PHONE}`);
    const afterItems = Array.isArray(lookupAfter.json?.data)
      ? (lookupAfter.json?.data as { id: string; reply: string | null; status: string }[])
      : [];
    const afterRow = afterItems.find((m) => m.id === guestMsg.id);
    check(
      "F3 customer list: guest lookup shows ANSWERED status and Monana reply",
      !!afterRow && afterRow.status === "ANSWERED" && afterRow.reply === "TEST Monana team reply to guest"
    );
    const liveAnswered = await http<{ items: { id: string; status: string; reply: string | null }[] }>(
      "GET",
      "/api/support/messages?scope=admin&status=ANSWERED",
      adminToken
    );
    const liveAnsweredRow = (liveAnswered.json?.data?.items ?? []).find((m) => m.id === guestMsg.id);
    check(
      "F3 live web route: replied message appears under status=ANSWERED with saved reply",
      liveAnswered.status === 200 && liveAnsweredRow?.status === "ANSWERED" && liveAnsweredRow?.reply === "TEST Monana team reply to guest"
    );
    const liveOpenAfter = await http<{ items: { id: string }[] }>(
      "GET",
      "/api/support/messages?scope=admin&status=OPEN",
      adminToken
    );
    check(
      "F3 live web route: replied message no longer appears under status=OPEN",
      !(liveOpenAfter.json?.data?.items ?? []).some((m) => m.id === guestMsg.id)
    );

    // F3.8 reply succeeds in DB even when WhatsApp bridge fails (stub 503 x3).
    const secondGuest = await supportPost({
      name: "TEST F3 Guest",
      phone: TEST_GUEST_PHONE,
      message: "TEST second guest message for failure path",
    });
    const secondId = (secondGuest.json?.data as { id?: string })?.id ?? "";
    if (secondId) createdMessageIds.push(secondId);
    stubMode = "fail503";
    stubHits = 0;
    const realConsoleError = console.error;
    console.error = () => {};
    let failReply: Awaited<ReturnType<typeof replyPost>>;
    try {
      failReply = await replyPost(secondId, { reply: "TEST reply saved despite bridge failure" }, adminToken);
    } finally {
      console.error = realConsoleError;
      stubMode = "ok";
    }
    const failData = (failReply.json?.data ?? {}) as {
      status?: string;
      reply?: string;
      whatsappDelivered?: boolean;
    };
    check(
      "F3 API: when WhatsApp bridge fails, reply is still saved (ANSWERED) with whatsappDelivered=false",
      failReply.status === 200 &&
        failData.status === "ANSWERED" &&
        failData.reply === "TEST reply saved despite bridge failure" &&
        failData.whatsappDelivered === false &&
        stubHits === 3,
      `status=${failReply.status} delivered=${String(failData.whatsappDelivered)} stubHits=${stubHits}`
    );
    const failDb = psqlScalar(
      `SELECT status || '|' || coalesce(reply,'') FROM "SupportMessage" WHERE id = '${secondId.replace(/'/g, "''")}';`
    );
    check(
      "F3 DB: failed-delivery reply persisted as ANSWERED",
      failDb === "ANSWERED|TEST reply saved despite bridge failure",
      failDb
    );

    // F3.9 UI markers + admin nav + bilingual copy.
    const supportChunk = containerGrepFiles(["support-message-submit"]);
    const supportChunkHasFields = (() => {
      if (!supportChunk[0]) return false;
      const r = spawnSync(
        "docker",
        [
          "compose",
          "exec",
          "-T",
          "web",
          "sh",
          "-c",
          `grep -cF "support-message-name" '${supportChunk[0]}' && grep -cF "support-message-phone" '${supportChunk[0]}' && grep -cF "support-message-text" '${supportChunk[0]}' && grep -cF "support-messages-list" '${supportChunk[0]}'`,
        ],
        { cwd: REPO, encoding: "utf8" }
      );
      return r.status === 0;
    })();
    check(
      "F3 UI bundle: support page chunk has form fields, submit button and My messages list testids",
      supportChunk.some((f) => f.includes("support/page")) && supportChunkHasFields
    );
    const adminMsgChunk = containerGrepFiles(["messages-status-filter"]);
    const adminMsgChunkOk = (() => {
      if (!adminMsgChunk[0]) return false;
      const r = spawnSync(
        "docker",
        [
          "compose",
          "exec",
          "-T",
          "web",
          "sh",
          "-c",
          `grep -cF "support-reply-input" '${adminMsgChunk[0]}' && grep -cF "support-reply-submit" '${adminMsgChunk[0]}' && grep -cF "message-open-" '${adminMsgChunk[0]}'`,
        ],
        { cwd: REPO, encoding: "utf8" }
      );
      return r.status === 0;
    })();
    check(
      "F3 admin UI bundle: /admin/messages chunk has status filter, open-thread button and reply box testids",
      adminMsgChunk.some((f) => f.includes("admin/messages/page")) && adminMsgChunkOk
    );
    const adminNavChunk = containerGrepFiles(["/admin/messages"]);
    check(
      "F3 admin nav: /admin/messages link built into admin layout chunk",
      adminNavChunk.some((f) => f.includes("admin/layout"))
    );
    const adminShellSrc = readFileSync(path.join(REPO, "apps/web/components/admin/AdminShell.tsx"), "utf8");
    check(
      "F3 admin nav source: AdminShell links /admin/messages with messages label",
      adminShellSrc.includes('href: "/admin/messages"')
    );
    check(
      "F3 i18n: support message copy has EN + SW twins (title/form/list/reply labels)",
      /supportMessageTitle:\s*\{\s*en:\s*"Message Monana Team",\s*sw:\s*"Ujumbe kwa Monana Team"/.test(webI18nSrc) &&
        /supportMessageSend:\s*\{\s*en:\s*"Send message",\s*sw:\s*"Tuma ujumbe"/.test(webI18nSrc) &&
        /supportMessageMyTitle:\s*\{\s*en:\s*"My messages",\s*sw:\s*"Ujumbe wangu"/.test(webI18nSrc) &&
        /supportMessageReplyLabel:\s*\{\s*en:\s*"Monana team reply",\s*sw:\s*"Jibu la timu ya Monana"/.test(webI18nSrc) &&
        /messagesAdminDesc:\s*\{\s*en:/.test(adminI18nSrc)
    );
    const supportViewSrc = readFileSync(
      path.join(REPO, "apps/web/components/customer/SupportView.tsx"),
      "utf8"
    );
    check(
      "F3 support page source: guest phone lookup + logged-in auto list + testids present",
      supportViewSrc.includes("/api/support/messages") &&
        supportViewSrc.includes("support-message-submit") &&
        supportViewSrc.includes("support-messages-list")
    );
    // Support SSR page returns 200 and renders the support page shell.
    const supportPage = await fetch(`${BASE}/support`);
    const supportHtml = await supportPage.text();
    check("F3 page: GET /support responds 200", supportPage.status === 200 && supportHtml.includes("support-page"));
  } finally {
    try {
      cleanupTestData(createdMessageIds);
    } catch (err) {
      console.log(`  FAIL cleanup — ${err instanceof Error ? err.message : String(err)}`);
      failed++;
      failures.push(`cleanup: ${err instanceof Error ? err.message : String(err)}`);
    }
    // Verify cleanup removed all TEST rows for our phones/users.
    try {
      const leftover = psqlScalar(`
        SELECT (SELECT count(*) FROM "SupportMessage" WHERE phone IN ('${TEST_GUEST_PHONE}','${TEST_RATE_PHONE}') OR "userId" = '${TEST_USER_ID}')
             + (SELECT count(*) FROM "Menu" WHERE name = '${TEST_MENU_NAME}')
             + (SELECT count(*) FROM "User" WHERE id IN ('${TEST_ADMIN_ID}','${TEST_USER_ID}'))
             + (SELECT count(*) FROM "CheckoutIntent" WHERE "userId" LIKE 'testfood%')
             + (SELECT count(*) FROM "BotSession" WHERE phone = '${TEST_BOT_PHONE}');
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
