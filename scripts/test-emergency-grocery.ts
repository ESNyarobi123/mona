/**
 * Emergency grocery order (oda ya dharura) — E2E suite.
 * Run: WEB_URL=http://127.0.0.1:3000 EMG_DB_PORT=5544 npx tsx scripts/test-emergency-grocery.ts
 * (5544 = docker socat forwarder 127.0.0.1:5544 -> db:5432 on the compose network)
 *
 * Creates clearly-TEST rows (users testem_*, product named "TEST Emergency …"),
 * exercises the real API + the real checkout-intent service, and deletes every
 * TEST row at the end. No WhatsApp messages are sent: the intent is fulfilled
 * via the real @monana/orders `fulfillCheckoutIntent` service directly,
 * skipping the notification wrappers that live in the API routes.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const BASE = process.env.WEB_URL ?? "http://127.0.0.1:3000";
const REPO = path.resolve(__dirname, "..");
const DB_PORT = Number(process.env.EMG_DB_PORT ?? 5544);

const TEST_USER_ID = "testem_user";
const TEST_USER_PHONE = "255700000921";
const TEST_USER_PWD = `TEST-${Math.random().toString(36).slice(2)}-emg`;
const TEST_ADMIN_ID = "testem_admin";
const TEST_ADMIN_PHONE = "255700000922";
const TEST_ADMIN_PWD = `TEST-${Math.random().toString(36).slice(2)}-emg`;
const TEST_PRODUCT_ID = "testem_product";
const TEST_CATEGORY_ID = "testem_category";

let passed = 0;
let failed = 0;
const failures: string[] = [];

function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    passed++;
    console.log(`  ✅ ${name}`);
  } else {
    failed++;
    failures.push(`${name}${detail ? ` — ${detail}` : ""}`);
    console.log(`  ❌ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function eq(name: string, actual: unknown, expected: unknown) {
  const ok = actual === expected;
  check(name, ok, ok ? "" : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

type Res<T> = { success: boolean; data?: T; error?: string };

async function http<T>(
  method: string,
  p: string,
  token?: string,
  body?: unknown
): Promise<{ status: number; json: Res<T> | null }> {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json: Res<T> | null = null;
  try {
    json = (await res.json()) as Res<T>;
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

async function api<T>(method: string, p: string, token?: string, body?: unknown): Promise<T> {
  const { status, json } = await http<T>(method, p, token, body);
  if (!json?.success || json.data === undefined) {
    throw new Error(`${method} ${p} -> ${status}: ${json?.error ?? "no data"}`);
  }
  return json.data;
}

// ---- env / psql helpers (same pattern as the other corrections suites) ----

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

function psql(sql: string): string[] {
  const user = dotenv.POSTGRES_USER;
  const db = dotenv.POSTGRES_DB;
  if (!user || !db) throw new Error("Missing POSTGRES_USER/POSTGRES_DB in .env");
  const out = execFileSync(
    "docker",
    ["compose", "exec", "-T", "db", "psql", "-q", "-U", user, "-d", db, "-t", "-A", "-v", "ON_ERROR_STOP=1"],
    { input: sql, cwd: REPO, encoding: "utf8" }
  );
  return out.split("\n").filter((l) => l.length > 0);
}

function psqlScalar(sql: string): string {
  return psql(sql)[0] ?? "";
}

async function bcryptHash(pw: string): Promise<string> {
  const bcrypt = (await import("bcryptjs")).default;
  return bcrypt.hash(pw, 10);
}

async function main() {
  console.log(`\n🧪 Emergency grocery order E2E @ ${BASE}\n`);

  // ---- setup ----
  psql(`
    DELETE FROM "Payment" WHERE "orderId" IN (SELECT id FROM "Order" WHERE "userId" IN ('${TEST_USER_ID}','${TEST_ADMIN_ID}'));
    DELETE FROM "OrderItem" WHERE "orderId" IN (SELECT id FROM "Order" WHERE "userId" IN ('${TEST_USER_ID}','${TEST_ADMIN_ID}'));
    DELETE FROM "Order" WHERE "userId" IN ('${TEST_USER_ID}','${TEST_ADMIN_ID}');
    DELETE FROM "CheckoutIntent" WHERE "userId" IN ('${TEST_USER_ID}','${TEST_ADMIN_ID}');
    DELETE FROM "OrderItem" WHERE "productId" = '${TEST_PRODUCT_ID}';
    DELETE FROM "Product" WHERE id = '${TEST_PRODUCT_ID}';
    DELETE FROM "Category" WHERE id = '${TEST_CATEGORY_ID}';
    DELETE FROM "User" WHERE id IN ('${TEST_USER_ID}','${TEST_ADMIN_ID}');
  `);

  const hash = await bcryptHash(TEST_USER_PWD);
  const adminHash = await bcryptHash(TEST_ADMIN_PWD);
  psql(`
    INSERT INTO "Category" (id, name) VALUES ('${TEST_CATEGORY_ID}', 'TEST Emergency Category');
    INSERT INTO "Product" (id, name, price, unit, module, available, "inStock", "categoryId", "createdAt", "updatedAt")
    VALUES ('${TEST_PRODUCT_ID}', 'TEST Emergency Rice 1kg', 12000, 'PIECE', 'GROCERY', true, true, '${TEST_CATEGORY_ID}', now(), now());
    INSERT INTO "User" (id, phone, name, role, password, locale, "createdAt", "updatedAt")
    VALUES ('${TEST_USER_ID}', '${TEST_USER_PHONE}', 'TEST Emergency User', 'CUSTOMER', '${hash}', 'sw', now(), now());
    INSERT INTO "User" (id, phone, name, role, password, locale, "createdAt", "updatedAt")
    VALUES ('${TEST_ADMIN_ID}', '${TEST_ADMIN_PHONE}', 'TEST Emergency Admin', 'ADMIN', '${adminHash}', 'sw', now(), now());
  `);

  try {
    // E1 — public fee endpoint matches the settings service
    const feeApi = await api<{ fee: number }>("GET", "/api/grocery/emergency-fee");
    check("E1a: GET /api/grocery/emergency-fee is public and returns a fee", feeApi.fee >= 0, `got ${feeApi.fee}`);
    check("E1b: fee equals the seeded default (5000)", feeApi.fee === 5000, `got ${feeApi.fee}`);

    const { status: loginStatus, json: loginJson } = await http<{ token: string }>(
      "POST",
      "/api/auth/login",
      undefined,
      { phone: TEST_USER_PHONE, password: TEST_USER_PWD }
    );
    const userToken = loginJson?.data?.token ?? "";
    check("E2a: TEST customer logs in", loginStatus === 200 && Boolean(userToken), `status ${loginStatus}`);

    const { status: adminLoginStatus, json: adminLoginJson } = await http<{ token: string }>(
      "POST",
      "/api/auth/login",
      undefined,
      { phone: TEST_ADMIN_PHONE, password: TEST_ADMIN_PWD }
    );
    const adminToken = adminLoginJson?.data?.token ?? "";
    check("E2b: TEST admin logs in", adminLoginStatus === 200 && Boolean(adminToken), `status ${adminLoginStatus}`);

    // Thursday = a non-delivery day for scheduled grocery (today is Wed 16 Dec 2026).
    const thursday = new Date("2026-12-17T10:00:00.000Z").toISOString();

    // E3 — negative: normal grocery order CANNOT target Thursday (day rule holds)
    const neg = await http<{ id: string }>("POST", "/api/orders", userToken, {
      userId: TEST_USER_ID,
      module: "GROCERY",
      channel: "WEB",
      items: [{ productId: TEST_PRODUCT_ID, quantity: 1 }],
      address: "TEST Emergency Street 1",
      note: "TEST regular order",
      scheduledFor: thursday,
      paymentTiming: "PAY_NOW",
    });
    check("E3: normal grocery order to Thursday is rejected (422)", neg.status === 422 || (neg.json?.success === false), `status ${neg.status} body ${JSON.stringify(neg.json)?.slice(0, 120)}`);

    // E4 — positive: emergency order to Thursday passes (bypass works)
    const emg = await api<{ id: string; total?: number }>("POST", "/api/orders", userToken, {
      userId: TEST_USER_ID,
      module: "GROCERY",
      channel: "WEB",
      items: [{ productId: TEST_PRODUCT_ID, quantity: 2 }],
      address: "TEST Emergency Street 2",
      note: "TEST emergency order — guests arrived",
      scheduledFor: thursday,
      paymentTiming: "PAY_NOW",
      isEmergency: true,
    });
    check("E4: emergency grocery order to Thursday is accepted", Boolean(emg.id), `got ${JSON.stringify(emg).slice(0, 120)}`);
    const intentId = emg.id;

    // E5 — the intent snapshot: isEmergency, fee, total = subtotal + delivery + fee
    const intentRaw = psqlScalar(
      `SELECT json_build_object('isEmergency',(payload->>'isEmergency')::boolean,'emergencyFee',(payload->>'emergencyFee')::numeric,'subtotal',(payload->>'subtotal')::numeric,'deliveryFee',(payload->>'deliveryFee')::numeric,'total',total)::text FROM "CheckoutIntent" WHERE id = '${intentId}';`
    );
    const intent = JSON.parse(intentRaw || "{}");
    eq("E5a: intent payload.isEmergency = true", intent.isEmergency, true);
    eq("E5b: intent payload.emergencyFee = 5000", Number(intent.emergencyFee), 5000);
    const subtotal = Number(intent.subtotal);
    const deliveryFee = Number(intent.deliveryFee);
    eq("E5c: intent subtotal = 2 × 12000", subtotal, 24000);
    eq(
      "E5d: intent total = subtotal + delivery + fee",
      Number(intent.total),
      subtotal + deliveryFee + 5000
    );

    // E6 — fulfil via the real service (no notifications) and check the Order row
    process.env.DATABASE_URL = `postgresql://${encodeURIComponent(dotenv.POSTGRES_USER)}:${encodeURIComponent(dotenv.POSTGRES_PASSWORD)}@127.0.0.1:${DB_PORT}/${dotenv.POSTGRES_DB}?connection_limit=5`;
    const ordersSvc = await import("@monana/orders");
    const fulfilled = await ordersSvc.fulfillCheckoutIntent(intentId, "TESTEM-REF-001");
    const order = fulfilled.order as unknown as {
      id: string;
      isEmergency?: boolean;
      emergencyFee?: string | number | null;
      total?: string | number;
      scheduledFor?: Date | null;
    };
    eq("E6a: Order.isEmergency = true", order.isEmergency, true);
    eq("E6b: Order.emergencyFee snapshot = 5000", Number(order.emergencyFee), 5000);
    check(
      "E6c: Order.scheduledFor stays on Thursday (bypassed, not snapped to a delivery day)",
      order.scheduledFor != null && new Date(order.scheduledFor).toISOString().startsWith("2026-12-17"),
      `got ${order.scheduledFor}`
    );
    eq(
      "E6d: Order.total includes the emergency fee",
      Number(order.total),
      subtotal + deliveryFee + 5000
    );

    // E7 — admin filter: ?emergency=1 finds it, ?emergency=0 hides it
    const unwrap = (v: { id: string }[] | { items?: { id: string }[] }) =>
      Array.isArray(v) ? v : (v.items ?? []);
    const emgList = unwrap(await api<{ id: string }[] | { items?: { id: string }[] }>("GET", "/api/orders?emergency=1&limit=100", adminToken));
    check("E7a: GET /api/orders?emergency=1 contains the order", emgList.some((o) => o.id === order.id));
    const regList = unwrap(await api<{ id: string }[] | { items?: { id: string }[] }>("GET", "/api/orders?emergency=0&limit=100", adminToken));
    check("E7b: GET /api/orders?emergency=0 excludes the order", !regList.some((o) => o.id === order.id));
    const noFilter = unwrap(await api<{ id: string }[] | { items?: { id: string }[] }>("GET", "/api/orders?limit=100", adminToken));
    check("E7c: no emergency param returns it too (default view unaffected)", noFilter.some((o) => o.id === order.id));
  } finally {
    // ---- cleanup ----
    psql(`
      DELETE FROM "Payment" WHERE "orderId" IN (SELECT id FROM "Order" WHERE "userId" IN ('${TEST_USER_ID}','${TEST_ADMIN_ID}')) OR "reference" = 'TESTEM-REF-001';
      DELETE FROM "OrderItem" WHERE "orderId" IN (SELECT id FROM "Order" WHERE "userId" IN ('${TEST_USER_ID}','${TEST_ADMIN_ID}')) OR "productId" = '${TEST_PRODUCT_ID}';
      DELETE FROM "Order" WHERE "userId" IN ('${TEST_USER_ID}','${TEST_ADMIN_ID}');
      DELETE FROM "CheckoutIntent" WHERE "userId" IN ('${TEST_USER_ID}','${TEST_ADMIN_ID}');
      DELETE FROM "Product" WHERE id = '${TEST_PRODUCT_ID}';
      DELETE FROM "Category" WHERE id = '${TEST_CATEGORY_ID}';
      DELETE FROM "User" WHERE id IN ('${TEST_USER_ID}','${TEST_ADMIN_ID}');
    `);
    const left = Number(
      psqlScalar(
        `SELECT count(*) FROM "User" WHERE id LIKE 'testem%' OR phone IN ('${TEST_USER_PHONE}','${TEST_ADMIN_PHONE}');`
      )
    );
    check("cleanup: all TEST emergency rows removed", left === 0, `${left} TEST rows left behind`);
  }

  console.log(`\n== SUMMARY: ${passed} passed, ${failed} failed ==\n`);
  if (failed > 0) {
    console.log("Failures:");
    for (const f of failures) console.log(`  - ${f}`);
    console.log();
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(`\n💥 Fatal test error: ${e instanceof Error ? e.message : e}\n`);
  process.exit(1);
});
