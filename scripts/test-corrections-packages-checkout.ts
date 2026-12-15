/**
 * Corrections tests — package "packages-checkout" (K1, K2, K3).
 * Run: WEB_URL=http://127.0.0.1:3000 npx tsx scripts/test-corrections-packages-checkout.ts
 *
 * Creates clearly-TEST rows (users id/phone prefixed TESTPKG/testpkg, packages
 * named "TEST Packages Checkout ..."), exercises the real API + order service
 * + DB state, and deletes every TEST row at the end.
 *
 * No WhatsApp messages are sent: the PAY_NOW checkout-intent route is used for
 * staging, and the intent is fulfilled by calling the real @monana/orders
 * `fulfillCheckoutIntent` service directly (skipping the notification wrappers
 * that live in the API route).
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import {
  computePackagePricing,
  computePackageLinePricing,
  getUpcomingGroceryDeliverySlots,
} from "@monana/utils";

const BASE = process.env.WEB_URL ?? "http://localhost:3000";
const REPO = path.resolve(__dirname, "..");
const WEB_CHUNKS = "/app/apps/web/.next/static/chunks";
const DB_TUNNEL_NAME = "monana-pkgtest-tunnel";
const DB_TUNNEL_PORT = Number(process.env.PKG_TEST_DB_PORT ?? 15433);

const TEST_ADMIN_ID = "testpkg_admin";
const TEST_ADMIN_PHONE = "255700000912";
const TEST_ADMIN_PWD = `TEST-${Math.random().toString(36).slice(2)}-pkg`;
const TEST_USER_1 = "testpkg_user_1";
const TEST_USER_2 = "testpkg_user_2";
const PKG_PREFIX = "TEST Packages Checkout";

type Res<T> = { success: boolean; data?: T; error?: string };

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

function approx(name: string, actual: number, expected: number) {
  const ok = Math.abs(actual - expected) < 0.005;
  check(name, ok, ok ? "" : `expected ${expected}, got ${actual}`);
}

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

// ---- env / psql helpers ----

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
    [
      "compose",
      "exec",
      "-T",
      "db",
      "psql",
      "-q",
      "-U",
      user,
      "-d",
      db,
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

// ---- running-web container bundle checks ----

function containerGrep(service: string, paths: string[], patterns: string[]): string[] {
  if (patterns.length === 0) return [];
  const args = [
    "compose",
    "exec",
    "-T",
    service,
    "grep",
    "-rlF",
    ...patterns.flatMap((p) => ["-e", p]),
    ...paths,
  ];
  const r = spawnSync("docker", args, { cwd: REPO, encoding: "utf8" });
  if (r.status === 1) return [];
  if (r.status !== 0) {
    throw new Error(`docker grep (${service}) failed: ${r.stderr || r.stdout}`);
  }
  return r.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
}

function webChunksWith(patterns: string[]): string[] {
  return containerGrep("web", [WEB_CHUNKS], patterns);
}

function webHasAll(patterns: string[]): boolean {
  return patterns.every((p) => webChunksWith([p]).length > 0);
}

// ---- TEST row setup / cleanup ----

function cleanupTestData() {
  psql(`
    DELETE FROM "BotSession" WHERE phone LIKE 'TESTPKG%';
    DELETE FROM "GroceryPackingCheck" WHERE "orderId" IN (SELECT id FROM "Order" WHERE "userId" LIKE 'testpkg%');
    DELETE FROM "Payment" WHERE "orderId" IN (SELECT id FROM "Order" WHERE "userId" LIKE 'testpkg%') OR "userId" LIKE 'testpkg%';
    DELETE FROM "OrderItem" WHERE "orderId" IN (SELECT id FROM "Order" WHERE "userId" LIKE 'testpkg%');
    DELETE FROM "Order" WHERE "userId" LIKE 'testpkg%';
    DELETE FROM "CheckoutIntent" WHERE "userId" LIKE 'testpkg%';
    DELETE FROM "GrocerySubscription" WHERE "userId" LIKE 'testpkg%';
    DELETE FROM "GroceryPackage" WHERE name LIKE '${PKG_PREFIX}%';
    DELETE FROM "User" WHERE id LIKE 'testpkg%' OR phone LIKE 'TESTPKG%';
  `);
}

function insertTestUser(id: string) {
  psql(`
    INSERT INTO "User" (id, phone, name, role, locale, "createdAt", "updatedAt")
    VALUES ('${id}', 'TESTPKG_${id}', 'TEST Packages ${id}', 'CUSTOMER', 'en', now(), now());
  `);
}

async function loginTestAdmin(): Promise<string> {
  const bcrypt = (await import("bcryptjs")).default;
  const hash = await bcrypt.hash(TEST_ADMIN_PWD, 10);
  psql(`
    DELETE FROM "User" WHERE id = '${TEST_ADMIN_ID}' OR phone = '${TEST_ADMIN_PHONE}';
    INSERT INTO "User" (id, phone, name, role, password, locale, "createdAt", "updatedAt")
    VALUES ('${TEST_ADMIN_ID}', '${TEST_ADMIN_PHONE}', 'TEST Admin Packages', 'ADMIN', '${hash}', 'en', now(), now());
  `);
  const { json } = await http<{ token: string }>("POST", "/api/auth/login", undefined, {
    phone: TEST_ADMIN_PHONE,
    password: TEST_ADMIN_PWD,
  });
  if (!json?.success || !json.data?.token) throw new Error(`Admin login failed: ${json?.error}`);
  return json.data.token;
}

// ---- DB tunnel so host tsx can call the real order service ----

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
        if (Date.now() - started > timeoutMs) {
          reject(new Error(`DB tunnel port ${port} did not open`));
        } else {
          setTimeout(attempt, 150);
        }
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
  const forwarder = `const net=require("net");net.createServer(s=>{const c=net.connect(5432,"db");s.pipe(c);c.pipe(s);s.on("error",()=>s.destroy());c.on("error",()=>s.destroy());}).listen(${DB_TUNNEL_PORT},"0.0.0.0");`;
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

type PkgItem = { productId: string; quantity: number };
type Quote = {
  subtotal: number;
  deliveryFee: number;
  total: number;
  freeDelivery: boolean;
  zoneId?: string | null;
};
type OneOff = {
  package: {
    id: string;
    name: string;
    promoLabel: string | null;
    price: number;
    discountPercent: number;
    orderCutoffHours: number;
  };
  items: {
    productId: string;
    name: string;
    quantity: number;
    originalPrice: number;
    price: number;
    originalLineTotal: number;
    lineTotal: number;
  }[];
  pricing: {
    subtotal: number;
    discountPercent: number;
    discountAmount: number;
    total: number;
    itemCount: number;
  };
  deliverySlots: { date: string; label: string; deliveryAt: string; weekLabel: string }[];
};

const round2 = (n: number) => Math.round(n * 100) / 100;

async function main() {
  console.log(`🧪 Corrections tests — packages-checkout (K1, K2, K3) @ ${BASE}\n`);
  cleanupTestData();
  let token = "";
  let tunnelStarted = false;
  let prismaClient: { $disconnect: () => Promise<void> } | null = null;

  try {
    const health = await http<{ status: string }>("GET", "/api/health");
    check("web health OK", health.status === 200 && health.json?.success === true);

    token = await loginTestAdmin();
    console.log("🔐 Admin login OK\n");

    // =====================================================================
    // Setup TEST data
    // =====================================================================
    insertTestUser(TEST_USER_1);
    insertTestUser(TEST_USER_2);

    const allProducts = await api<
      { id: string; name: string; price: number; available: boolean; inStock: boolean; unit: string }[]
    >("GET", "/api/grocery/products?all=1", token);
    const usable = allProducts.filter((p) => p.available && p.inStock && Number(p.price) > 0);
    const p0 = usable[0];
    const p1 = usable.find((p) => p.id !== p0?.id && Number(p.price) !== Number(p0?.price)) ?? usable[1];
    check("have 2 usable TEST grocery products", !!p0 && !!p1, `got ${usable.length}`);
    if (!p0 || !p1) throw new Error("not enough grocery products");

    const qty0 = 2;
    const qty1 = 1;
    const pkgItems: PkgItem[] = [
      { productId: p0.id, quantity: qty0 },
      { productId: p1.id, quantity: qty1 },
    ];
    const origSubtotal = round2(Number(p0.price) * qty0 + Number(p1.price) * qty1);
    const DISCOUNT = 10;
    const discUnit0 = Math.round(Number(p0.price) * (100 - DISCOUNT)) / 100;
    const discUnit1 = Math.round(Number(p1.price) * (100 - DISCOUNT)) / 100;
    const discSubtotal = round2(discUnit0 * qty0 + discUnit1 * qty1);

    // =====================================================================
    // K3 — discounts + promo label on packages
    // =====================================================================
    console.log("── K3: package discounts + promoLabel management ──");

    const pkg = await api<{
      id: string;
      name: string;
      promoLabel: string | null;
      discountPercent: number;
      price: number;
      orderCutoffHours: number;
      active: boolean;
    }>("POST", "/api/grocery/packages", token, {
      name: `${PKG_PREFIX} Deal ${Date.now()}`,
      description: "TEST package for corrections",
      promoLabel: "Punguzo la wiki",
      kind: "WEEKLY_BASKET",
      price: origSubtotal,
      items: pkgItems,
      discountPercent: DISCOUNT,
      freeDelivery: false,
      orderCutoffHours: 24,
      active: true,
    });
    check("created TEST package with discountPercent + promoLabel", !!pkg.id, pkg.id);
    eq("K3 create returns promoLabel", pkg.promoLabel, "Punguzo la wiki");
    eq("K3 create returns discountPercent=10", Number(pkg.discountPercent), DISCOUNT);

    const adminAll = await api<{ id: string; promoLabel: string | null; discountPercent: number }[]>(
      "GET",
      "/api/grocery/packages?all=1",
      token
    );
    const adminPkg = adminAll.find((p) => p.id === pkg.id);
    check("K3 admin list includes TEST package", !!adminPkg);
    eq("K3 admin list exposes promoLabel", adminPkg?.promoLabel, "Punguzo la wiki");
    eq("K3 admin list exposes discountPercent", Number(adminPkg?.discountPercent), DISCOUNT);

    const publicPkgs = await api<{ id: string; promoLabel: string | null; discountPercent: number }[]>(
      "GET",
      "/api/grocery/packages"
    );
    const publicPkg = publicPkgs.find((p) => p.id === pkg.id);
    check("K3 public packages endpoint includes TEST package", !!publicPkg);
    eq("K3 public packages payload exposes promoLabel", publicPkg?.promoLabel, "Punguzo la wiki");

    // The admin form PATCHes the full package payload (see admin/grocery/packages page),
    // so mirror that shape here.
    const adminPkgBody = {
      name: pkg.name,
      description: "TEST package for corrections",
      promoLabel: "TEST Promo Updated" as string | null,
      kind: "WEEKLY_BASKET",
      price: origSubtotal,
      items: pkgItems,
      deliveriesPerMonth: 1,
      discountPercent: DISCOUNT,
      freeDelivery: false,
      orderCutoffHours: 24,
      active: true,
    };
    const patchedPromo = await api<{ id: string; promoLabel: string | null }>(
      "PATCH",
      `/api/grocery/packages/${pkg.id}`,
      token,
      adminPkgBody
    );
    eq("K3 PATCH promoLabel updates value", patchedPromo.promoLabel, "TEST Promo Updated");
    const patchedClear = await api<{ id: string; promoLabel: string | null }>(
      "PATCH",
      `/api/grocery/packages/${pkg.id}`,
      token,
      { ...adminPkgBody, promoLabel: null }
    );
    eq("K3 PATCH promoLabel null clears badge", patchedClear.promoLabel, null);
    eq(
      "K3 DB promoLabel is NULL after clear",
      psqlScalar(`SELECT coalesce("promoLabel", '<NULL>') FROM "GroceryPackage" WHERE id = '${pkg.id}';`),
      "<NULL>"
    );
    await api("PATCH", `/api/grocery/packages/${pkg.id}`, token, {
      ...adminPkgBody,
      promoLabel: "Punguzo la wiki",
    });
    eq(
      "K3 DB promoLabel restored",
      psqlScalar(`SELECT "promoLabel" FROM "GroceryPackage" WHERE id = '${pkg.id}';`),
      "Punguzo la wiki"
    );

    // second package: no discount, longer cutoff (168h) for delivery-day constraint checks
    const origSubtotal2 = round2(Number(p0.price) * 1);
    const pkg2 = await api<{ id: string; orderCutoffHours: number; discountPercent: number }>(
      "POST",
      "/api/grocery/packages",
      token,
      {
        name: `${PKG_PREFIX} LongCutoff ${Date.now()}`,
        description: "TEST cutoff package",
        kind: "WEEKLY_BASKET",
        price: origSubtotal2,
        items: [{ productId: p0.id, quantity: 1 }],
        discountPercent: 0,
        freeDelivery: false,
        orderCutoffHours: 168,
        active: true,
      }
    );
    eq("created cutoff TEST package (168h, 0% discount)", pkg2.orderCutoffHours, 168);

    // Package-card UI markers / copy
    check(
      "K3 GroceryShopView bundle has discount/promo/buy/subscribe/share testids",
      webHasAll([
        "buy-package-",
        "subscribe-package-",
        "share-package-",
        "package-discount-",
        "package-promo-",
        "package-pricing-",
      ])
    );
    check(
      "K3 bundle has struck price + sale badge CSS markers",
      webHasAll(["store-card__price-original", "store-card__deal-badge", "store-card__promo-badge"])
    );
    check(
      "K3 web bundle has bilingual discount card copy (EN + SW)",
      webHasAll([
        "Buy package (one-off)",
        "Nunua kifurushi (mara moja)",
        "You save",
        "Unaokoa",
        "Share",
        "Shiriki",
      ])
    );
    check(
      "K3 admin packages bundle has promoLabel form + EN/SW labels",
      webHasAll(["pkg-promo-label", "Promo label", "Lebo ya ofa", "Punguzo la wiki"])
    );

    // =====================================================================
    // K1 — one-off package purchase without subscription + delivery day
    // =====================================================================
    console.log("\n── K1: one-off package purchase + delivery day ──");

    const oneOff = await api<OneOff>("GET", `/api/grocery/packages/${pkg.id}/one-off?locale=en`);
    eq("K1 one-off returns package id", oneOff.package.id, pkg.id);
    eq("K1 one-off package discountPercent", oneOff.package.discountPercent, DISCOUNT);
    eq("K1 one-off package promoLabel", oneOff.package.promoLabel, "Punguzo la wiki");
    eq("K1 one-off package orderCutoffHours", oneOff.package.orderCutoffHours, 24);
    eq("K1 one-off returns 2 package items", oneOff.items.length, 2);

    const item0 = oneOff.items.find((it) => it.productId === p0.id);
    const item1 = oneOff.items.find((it) => it.productId === p1.id);
    check("K1 snapshot contains p0 quantity 2", item0?.quantity === qty0);
    check("K1 snapshot contains p1 quantity 1", item1?.quantity === qty1);
    approx("K1 p0 original unit price preserved", Number(item0?.originalPrice), Number(p0.price));
    approx("K1 p0 unit price discounted by 10%", Number(item0?.price), discUnit0);
    approx("K1 p1 unit price discounted by 10%", Number(item1?.price), discUnit1);
    approx("K1 p0 lineTotal = discounted unit * qty", Number(item0?.lineTotal), round2(discUnit0 * qty0));
    approx("K1 p1 lineTotal = discounted unit * qty", Number(item1?.lineTotal), round2(discUnit1 * qty1));

    approx("K1 pricing.subtotal = original items sum", oneOff.pricing.subtotal, origSubtotal);
    approx(
      "K1 pricing.discountAmount = original - discounted",
      oneOff.pricing.discountAmount,
      round2(origSubtotal - discSubtotal)
    );
    approx("K1 pricing.total = sum discounted line totals", oneOff.pricing.total, discSubtotal);
    const helperPricing = computePackagePricing(origSubtotal, DISCOUNT);
    approx("K3 one-off pricing matches computePackagePricing helper", oneOff.pricing.total, helperPricing.total);
    const helperLine = computePackageLinePricing(Number(p0.price), qty0, DISCOUNT);
    approx("K3 one-off line matches computePackageLinePricing helper", Number(item0?.lineTotal), helperLine.lineTotal);

    const expectedSlots24 = getUpcomingGroceryDeliverySlots({ cutoffHours: 24, locale: "en" });
    check("K1 one-off returns delivery slots", oneOff.deliverySlots.length > 0, `got ${oneOff.deliverySlots.length}`);
    eq(
      "K1 one-off deliverySlots match cutoff=24 schedule",
      oneOff.deliverySlots.map((s) => s.deliveryAt).join(","),
      expectedSlots24.map((s) => s.deliveryAt).join(",")
    );
    check(
      "K1 every slot is Wed/Sat and respects 24h cutoff",
      oneOff.deliverySlots.every((s) => {
        const d = new Date(s.deliveryAt);
        const dow = new Date(new Date(s.date + "T06:00:00Z").getTime()).getUTCDay();
        return (dow === 3 || dow === 6) && d.getTime() - Date.now() >= 24 * 3_600_000 - 2000;
      })
    );

    const oneOffSw = await api<OneOff>("GET", `/api/grocery/packages/${pkg.id}/one-off?locale=sw`);
    check(
      "K1 locale=sw one-off returns Swahili delivery slot labels",
      oneOffSw.deliverySlots.length > 0 &&
        oneOffSw.deliverySlots.every((s) => /Jumatano|Jumamosi/.test(s.label)),
      oneOffSw.deliverySlots.map((s) => s.label).join(" | ")
    );

    const oneOff2 = await api<OneOff>("GET", `/api/grocery/packages/${pkg2.id}/one-off?locale=en`);
    const expectedSlots168 = getUpcomingGroceryDeliverySlots({ cutoffHours: 168, locale: "en" });
    eq(
      "K1 cutoff=168 package deliverySlots match 168h schedule",
      oneOff2.deliverySlots.map((s) => s.deliveryAt).join(","),
      expectedSlots168.map((s) => s.deliveryAt).join(",")
    );
    check(
      "K1 larger cutoff shrinks available delivery slots",
      oneOff2.deliverySlots.length < oneOff.deliverySlots.length,
      `168h=${oneOff2.deliverySlots.length}, 24h=${oneOff.deliverySlots.length}`
    );
    check(
      "K1 cutoff=168 slots are all >= 168h away",
      oneOff2.deliverySlots.every((s) => new Date(s.deliveryAt).getTime() - Date.now() >= 168 * 3_600_000 - 2000)
    );
    eq("K1 0%-discount package returns discountAmount 0", oneOff2.pricing.discountAmount, 0);
    approx("K1 0%-discount package total = subtotal", oneOff2.pricing.total, oneOff2.pricing.subtotal);

    const missing = await http<OneOff>("GET", `/api/grocery/packages/does-not-exist/one-off`);
    eq("K1 one-off unknown package returns 404", missing.status, 404);

    const quotePkg = await api<Quote>("POST", "/api/delivery/quote", undefined, {
      module: "GROCERY",
      address: "TEST Address, Dar es Salaam",
      packageId: pkg.id,
    });
    const quoteItems = await api<Quote>("POST", "/api/delivery/quote", undefined, {
      module: "GROCERY",
      address: "TEST Address, Dar es Salaam",
      items: pkgItems,
    });
    approx("K1 delivery quote package subtotal = discounted items total", quotePkg.subtotal, Math.round(discSubtotal));
    check(
      "K1 package quote subtotal is below un-discounted items subtotal",
      quotePkg.subtotal < quoteItems.subtotal,
      `pkg=${quotePkg.subtotal}, items=${quoteItems.subtotal}`
    );
    approx("K1 package quote total = discounted subtotal + delivery fee", quotePkg.total, quotePkg.subtotal + quotePkg.deliveryFee);

    const chosenSlot = oneOff.deliverySlots[0];
    check("K1 have a deliverable slot for order", !!chosenSlot);
    const orderBody = {
      userId: TEST_USER_1,
      module: "GROCERY",
      channel: "WEB",
      packageId: pkg.id,
      address: "TEST Address, Kinondoni",
      note: "TEST one-off package order",
      scheduledFor: chosenSlot.deliveryAt,
      giftToName: "TEST Gift Recipient",
      giftToPhone: "255700009991",
      paymentTiming: "PAY_NOW",
      // Deliberately bogus client items — must be ignored when packageId is supplied.
      items: [{ productId: p0.id, quantity: 99 }],
    };
    const created = await api<{
      id: string;
      kind: string;
      module: string;
      total: number;
      status: string;
      paymentToken: string;
    }>("POST", "/api/orders", token, orderBody);
    eq("K1 package checkout stages CHECKOUT_INTENT", created.kind, "CHECKOUT_INTENT");
    eq("K1 package checkout starts AWAITING_PAYMENT", created.status, "AWAITING_PAYMENT");
    approx(
      "K1 checkout intent total = discounted items + delivery fee",
      Number(created.total),
      quotePkg.subtotal + quotePkg.deliveryFee
    );

    const intentPayloadRaw = psqlScalar(
      `SELECT payload::text FROM "CheckoutIntent" WHERE id = '${created.id}';`
    );
    const payload = JSON.parse(intentPayloadRaw) as {
      userId: string;
      module: string;
      packageId?: string;
      packageOrderCutoffHours?: number;
      subscriptionId?: string;
      giftToName?: string;
      giftToPhone?: string;
      scheduledFor?: string;
      lineItems: { productId: string | null; name: string; price: number; quantity: number }[];
      subtotal: number;
      deliveryFee: number;
    };
    eq("K1 intent payload packageId set", payload.packageId, pkg.id);
    eq("K1 intent payload carries packageOrderCutoffHours", payload.packageOrderCutoffHours, 24);
    eq("K1 intent payload has no subscriptionId", payload.subscriptionId, undefined);
    eq("K1 intent payload scheduledFor = chosen delivery day", payload.scheduledFor, chosenSlot.deliveryAt);
    eq("K2 intent payload giftToName persisted", payload.giftToName, "TEST Gift Recipient");
    eq("K2 intent payload giftToPhone persisted", payload.giftToPhone, "255700009991");
    eq("K1 intent lineItems length equals package item count", payload.lineItems.length, 2);
    const pl0 = payload.lineItems.find((it) => it.productId === p0.id);
    const pl1 = payload.lineItems.find((it) => it.productId === p1.id);
    eq("K1 intent snapshot ignores client-supplied items (qty 2, not 99)", pl0?.quantity, qty0);
    eq("K1 intent snapshot p1 qty", pl1?.quantity, qty1);
    approx("K1 intent item p0 snapshots discounted price", Number(pl0?.price), discUnit0);
    approx("K1 intent item p1 snapshots discounted price", Number(pl1?.price), discUnit1);
    approx("K1 intent payload subtotal = discounted items", Number(payload.subtotal), Math.round(discSubtotal));
    approx("K1 intent payload deliveryFee = package quote fee", Number(payload.deliveryFee), quotePkg.deliveryFee);
    approx(
      "K1 intent payload line items sum to subtotal",
      payload.lineItems.reduce((s, it) => s + Number(it.price) * Number(it.quantity), 0),
      Number(payload.subtotal)
    );

    const ordersBefore = Number(psqlScalar(`SELECT count(*) FROM "Order" WHERE "userId" = '${TEST_USER_1}';`));
    const subsBefore = Number(
      psqlScalar(`SELECT count(*) FROM "GrocerySubscription" WHERE "userId" = '${TEST_USER_1}';`)
    );
    eq("K1 no Order row created at intent stage", ordersBefore, 0);
    eq("K1 no GrocerySubscription row created at intent stage", subsBefore, 0);

    // Validation errors
    {
      const noDay = await http<unknown>("POST", "/api/orders", token, { ...orderBody, scheduledFor: undefined });
      eq("K1 package order without scheduledFor rejected (422)", noDay.status, 422);
      check(
        "K1 missing delivery day error mentions choosing a delivery day",
        String(noDay.json?.error ?? "").includes("Chagua siku ya kupokea mzigo"),
        String(noDay.json?.error)
      );

      const both = await http<unknown>("POST", "/api/orders", token, {
        ...orderBody,
        subscriptionId: "test_sub_conflict",
      });
      eq("K1 packageId + subscriptionId rejected (422)", both.status, 422);
      check(
        "K1 package+subscription error explains incompatibility",
        String(both.json?.error ?? "").includes("haiwezi kuunganishwa na usajili"),
        String(both.json?.error)
      );

      const wrongModule = await http<unknown>("POST", "/api/orders", token, {
        ...orderBody,
        module: "RESTAURANT",
      });
      eq("K1 packageId with RESTAURANT module rejected (422)", wrongModule.status, 422);
      check(
        "K1 non-grocery package error explains grocery-only",
        String(wrongModule.json?.error ?? "").includes("grocery pekee"),
        String(wrongModule.json?.error)
      );

      const badDay = new Date(new Date(chosenSlot.deliveryAt).getTime() + 24 * 3_600_000).toISOString();
      const invalidDay = await http<unknown>("POST", "/api/orders", token, {
        ...orderBody,
        scheduledFor: badDay,
      });
      eq("K1 package order on non delivery day rejected (400)", invalidDay.status, 400);
      check(
        "K1 invalid delivery day error mentions Wed/Sat",
        String(invalidDay.json?.error ?? "").includes("Jumatano na Jumamosi"),
        String(invalidDay.json?.error)
      );

      const tooSoon = await http<unknown>("POST", "/api/orders", token, {
        ...orderBody,
        packageId: pkg2.id,
        scheduledFor: chosenSlot.deliveryAt,
      });
      eq("K1 delivery day before package cutoff rejected (400)", tooSoon.status, 400);
      check(
        "K1 cutoff error mentions cutoff passed",
        String(tooSoon.json?.error ?? "").includes("Muda wa kuagiza"),
        String(tooSoon.json?.error)
      );

      await api("PATCH", `/api/grocery/packages/${pkg2.id}`, token, { active: false });
      const inactiveOrder = await http<unknown>("POST", "/api/orders", token, {
        ...orderBody,
        packageId: pkg2.id,
        scheduledFor: oneOff2.deliverySlots[0]?.deliveryAt ?? chosenSlot.deliveryAt,
      });
      check("K1 inactive package order rejected (4xx)", inactiveOrder.status >= 400 && inactiveOrder.status < 500, `status ${inactiveOrder.status}`);
      const inactiveOneOff = await http<OneOff>("GET", `/api/grocery/packages/${pkg2.id}/one-off`);
      eq("K1 inactive package one-off returns 404", inactiveOneOff.status, 404);
      await api("PATCH", `/api/grocery/packages/${pkg2.id}`, token, { active: true });
    }

    // Fulfil the checkout intent through the real order service (no WhatsApp send)
    await startDbTunnel();
    tunnelStarted = true;
    process.env.DATABASE_URL = `postgresql://${encodeURIComponent(dotenv.POSTGRES_USER)}:${encodeURIComponent(
      dotenv.POSTGRES_PASSWORD
    )}@127.0.0.1:${DB_TUNNEL_PORT}/${encodeURIComponent(dotenv.POSTGRES_DB)}?schema=public`;
    const dbmod = await import("@monana/db");
    prismaClient = dbmod.prisma;
    const ordersSvc = await import("@monana/orders");
    const reference = `TESTPKG${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
    const fulfilled = await ordersSvc.fulfillCheckoutIntent(created.id, reference);
    const order = fulfilled.order as unknown as {
      id: string;
      module: string;
      orderType: string | null;
      subscriptionId: string | null;
      subtotal: unknown;
      deliveryFee: unknown;
      total: unknown;
      address: string | null;
      note: string | null;
      giftToName: string | null;
      giftToPhone: string | null;
      scheduledFor: Date | null;
      items: { productId: string | null; price: unknown; quantity: unknown }[];
    };
    const payment = fulfilled.payment as unknown as {
      amount: unknown;
      status: string;
      reference: string | null;
      userId: string;
    };

    eq("K1 fulfilled order module is GROCERY", order.module, "GROCERY");
    eq("K1 fulfilled package order is ON_DEMAND (not SUBSCRIPTION)", order.orderType, "ON_DEMAND");
    eq("K1 fulfilled package order has no subscriptionId", order.subscriptionId, null);
    eq("K2 fulfilled order stores giftToName", order.giftToName, "TEST Gift Recipient");
    eq("K2 fulfilled order stores giftToPhone", order.giftToPhone, "255700009991");
    approx("K1 fulfilled order subtotal = discounted items", Number(order.subtotal), Math.round(discSubtotal));
    approx("K1 fulfilled order deliveryFee = quote fee", Number(order.deliveryFee), quotePkg.deliveryFee);
    approx("K1 fulfilled order total = discounted items + deliveryFee", Number(order.total), Number(created.total));
    eq(
      "K1 fulfilled order scheduledFor = chosen delivery day",
      order.scheduledFor ? new Date(order.scheduledFor).toISOString() : null,
      chosenSlot.deliveryAt
    );
    eq("K1 fulfilled order item count = 2", order.items.length, 2);
    const oi0 = order.items.find((it) => it.productId === p0.id);
    const oi1 = order.items.find((it) => it.productId === p1.id);
    approx("K1 OrderItem p0 price is discounted unit price", Number(oi0?.price), discUnit0);
    approx("K1 OrderItem p1 price is discounted unit price", Number(oi1?.price), discUnit1);
    eq("K1 OrderItem p0 quantity", Number(oi0?.quantity), qty0);
    eq("K1 OrderItem p1 quantity", Number(oi1?.quantity), qty1);

    approx("K1 payment amount equals order total", Number(payment.amount), Number(created.total));
    eq("K1 payment status starts AWAITING_CONFIRMATION", payment.status, "AWAITING_CONFIRMATION");
    eq("K1 payment belongs to TEST user", payment.userId, TEST_USER_1);
    check("K1 payment reference normalized/stored", !!payment.reference, String(payment.reference));

    eq(
      "K1 exactly one TEST order exists after fulfilment",
      Number(psqlScalar(`SELECT count(*) FROM "Order" WHERE "userId" = '${TEST_USER_1}';`)),
      1
    );
    eq(
      "K1 no GrocerySubscription row exists after one-off fulfilment",
      Number(psqlScalar(`SELECT count(*) FROM "GrocerySubscription" WHERE "userId" = '${TEST_USER_1}';`)),
      0
    );
    eq(
      "K1 intent marked consumed with orderId",
      psqlScalar(`SELECT ("consumedAt" IS NOT NULL)::text || '|' || coalesce("orderId", '') FROM "CheckoutIntent" WHERE id = '${created.id}';`),
      `true|${order.id}`
    );

    const orderDetail = await api<{
      id: string;
      giftToName: string | null;
      giftToPhone: string | null;
      scheduledFor: string | null;
      orderType: string | null;
      total: number;
      items: { productId: string | null; price: number }[];
    }>("GET", `/api/orders/${order.id}`, token);
    eq("K2 admin order GET returns giftToName", orderDetail.giftToName, "TEST Gift Recipient");
    eq("K2 admin order GET returns giftToPhone", orderDetail.giftToPhone, "255700009991");
    eq("K1 admin order GET returns ON_DEMAND orderType", orderDetail.orderType, "ON_DEMAND");
    eq(
      "K1 admin order GET returns scheduledFor",
      orderDetail.scheduledFor ? new Date(orderDetail.scheduledFor).toISOString() : null,
      chosenSlot.deliveryAt
    );
    approx("K1 admin order GET total matches discounted + delivery", Number(orderDetail.total), Number(created.total));
    const od0 = orderDetail.items.find((it) => it.productId === p0.id);
    approx("K1 admin order GET item price is discounted", Number(od0?.price), discUnit0);

    // Existing subscription path still works
    {
      const subResult = await api<{
        subscription: { id: string; status: string; packageId: string };
        checkoutIntentId: string;
      }>("POST", "/api/grocery/subscriptions", token, {
        userId: TEST_USER_2,
        packageId: pkg.id,
        address: "TEST Address, Dar es Salaam",
        preferredDayOfWeek: 6,
      });
      eq("K1 subscribe path still creates PENDING_PAYMENT subscription", subResult.subscription.status, "PENDING_PAYMENT");
      eq("K1 subscribe path links packageId", subResult.subscription.packageId, pkg.id);
      check("K1 subscribe path returns checkoutIntentId", !!subResult.checkoutIntentId);
      eq(
        "K1 subscribe intent payload carries subscriptionId",
        psqlScalar(
          `SELECT payload->>'subscriptionId' FROM "CheckoutIntent" WHERE id = '${subResult.checkoutIntentId}';`
        ),
        subResult.subscription.id
      );
    }

    // =====================================================================
    // K2 — share button + gift checkout
    // =====================================================================
    console.log("\n── K2: share button + gift checkout ──");

    const share = await import("../apps/web/lib/share");
    const wa = share.whatsAppShareUrl("Order fresh food ✓ & more");
    check("K2 whatsAppShareUrl uses wa.me/?text=", wa.startsWith("https://wa.me/?text="), wa.slice(0, 40));
    eq(
      "K2 share URL text round-trips promo message",
      decodeURIComponent(wa.slice("https://wa.me/?text=".length)),
      "Order fresh food ✓ & more"
    );
    const prevAppUrl = process.env.NEXT_PUBLIC_APP_URL;
    process.env.NEXT_PUBLIC_APP_URL = "https://monanafood.co.tz/extra/path";
    eq("K2 appOrigin reduces NEXT_PUBLIC_APP_URL to origin", share.appOrigin(), "https://monanafood.co.tz");
    if (prevAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = prevAppUrl;

    check(
      "K2 checkout bundle ships share + gift form testids",
      webHasAll([
        "checkout-share-button",
        "checkout-gift-section",
        "gift-to-name",
        "gift-to-phone",
        "https://wa.me/?text=",
      ])
    );
    check(
      "K2 buy page bundle ships share + gift + total/savings testids",
      webHasAll([
        "package-buy-page",
        "package-buy-address",
        "package-buy-note",
        "package-buy-total",
        "package-buy-savings",
        "package-buy-share",
        "package-buy-submit",
      ])
    );
    check(
      "K2 web bundle has bilingual gift/share copy (EN + SW)",
      webHasAll([
        "Send as gift (Zawadi)",
        "Tuma kama zawadi (Zawadi)",
        "Recipient name",
        "Jina la mpokeaji",
        "Recipient phone",
        "Simu ya mpokeaji",
        "Check out this package from Monana Market:",
        "Angalia kifurushi hiki kutoka Monana Market:",
        "Order fresh groceries, restaurant meals and gift packages at Monana:",
        "Agiza grocery fresh, chakula na vifurushi vya zawadi kwenye Monana:",
      ])
    );
    check(
      "K2 admin orders bundle ships gift details badge + EN/SW labels",
      webHasAll(["order-gift-details", "Gift for:", "Zawadi kwa:"])
    );

    const packagesHtml = await fetch(`${BASE}/grocery/packages`);
    eq("K2 GET /grocery/packages serves 200", packagesHtml.status, 200);
    const buyHtml = await fetch(`${BASE}/grocery/packages/${pkg.id}/buy`);
    eq("K1 GET /grocery/packages/:id/buy serves 200", buyHtml.status, 200);

    // Bot one-off link (small secondary flow)
    process.env.API_BASE_URL = `${BASE}/api`;
    const botSession = await import("../apps/bot/src/services/session.service");
    const botGrocery = await import("../apps/bot/src/handlers/grocery.handler");
    const botPhone = `TESTPKG_BOT_${Date.now()}`;
    const botPackages = [
      {
        id: pkg.id,
        name: pkg.name,
        price: origSubtotal,
        kind: "WEEKLY_BASKET",
        frequency: "WEEKLY",
        kindLabel: "Weekly",
      },
    ];
    const prevWebApp = process.env.WEB_APP_URL;
    process.env.WEB_APP_URL = "https://monanafood.co.tz";
    botSession.patchSession(botPhone, "CHOOSING_PACKAGE", { groceryPackages: botPackages, locale: "en" });
    let botReply = "";
    await botGrocery.handlePackageChoice(botPhone, "b1", async (t) => {
      botReply = t;
    });
    check(
      "K1 bot b1 replies with one-off web link",
      botReply.includes(`https://monanafood.co.tz/grocery/packages/${pkg.id}/buy`),
      botReply.split("\n").slice(0, 3).join(" | ")
    );
    check("K1 bot b1 reply names the package", botReply.includes(`Buy *${pkg.name}* once`));
    botReply = "";
    await botGrocery.handlePackageChoice(botPhone, "b99", async (t) => {
      botReply = t;
    });
    check("K1 bot out-of-range b99 does not return a link", !botReply.includes("/buy"), botReply.slice(0, 80));

    botSession.patchSession(botPhone, "CHOOSING_PACKAGE", { groceryPackages: botPackages, locale: "sw" });
    botReply = "";
    await botGrocery.handlePackageChoice(botPhone, "nunua 1", async (t) => {
      botReply = t;
    });
    check(
      "K1 bot SW nunua 1 replies with Swahili one-off copy + link",
      botReply.includes(`Nunua *${pkg.name}* mara moja`) &&
        botReply.includes(`https://monanafood.co.tz/grocery/packages/${pkg.id}/buy`),
      botReply.split("\n").slice(0, 3).join(" | ")
    );

    process.env.WEB_APP_URL = "http://example.test/ignored";
    botReply = "";
    await botGrocery.handlePackageChoice(botPhone, "b1", async (t) => {
      botReply = t;
    });
    check(
      "K1 bot link origin honours WEB_APP_URL",
      botReply.includes(`http://example.test/grocery/packages/${pkg.id}/buy`),
      botReply.split("\n").slice(0, 3).join(" | ")
    );
    if (prevWebApp === undefined) delete process.env.WEB_APP_URL;
    else process.env.WEB_APP_URL = prevWebApp;

    botSession.patchSession(botPhone, "CHOOSING_PACKAGE", { groceryPackages: botPackages, locale: "en" });
    botReply = "";
    await botGrocery.handlePackageChoice(botPhone, "1", async (t) => {
      botReply = t;
    });
    check(
      "K1 bot numeric choice still enters subscription delivery-day flow",
      !botReply.includes("/grocery/packages/") && /Delivery day/i.test(botReply),
      botReply.split("\n").slice(0, 3).join(" | ")
    );
  } catch (err) {
    failed++;
    const msg = err instanceof Error ? err.message : String(err);
    failures.push(`fatal: ${msg}`);
    console.error(`\n💥 Fatal test error: ${msg}`);
  } finally {
    try {
      if (prismaClient) await prismaClient.$disconnect();
    } catch {
      /* ignore */
    }
    cleanupTestData();
    if (tunnelStarted) stopDbTunnel();
    else stopDbTunnel();
  }

  console.log(`\n${failed === 0 ? "✅ ALL PASSED" : "❌ SOME FAILED"} — ${passed} passed, ${failed} failed`);
  if (failures.length) {
    console.log("\nFailures:");
    for (const f of failures) console.log(`  - ${f}`);
  }
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  cleanupTestData();
  stopDbTunnel();
  process.exit(1);
});
