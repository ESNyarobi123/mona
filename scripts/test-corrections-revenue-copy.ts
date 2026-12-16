/**
 * Corrections tests — package "revenue-copy" (R1, M1, C1, C2).
 * Run: WEB_URL=http://127.0.0.1:3000 npx tsx scripts/test-corrections-revenue-copy.ts
 *
 * R1 uses TEST rows (ids prefixed "testrev_", user phone "TESTREV...") inserted
 * directly via `docker compose exec -T db psql` (the orders API would fire admin
 * WhatsApp notifications on the POD path). Rows are deleted again at the end.
 * No real WhatsApp messages are sent; no .env values are printed.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const BASE = process.env.WEB_URL ?? "http://localhost:3000";
const REPO = path.resolve(__dirname, "..");
// No pre-existing admin password is known (SQL files hold hashes only), so like
// test-corrections-bot-core.ts we create a clearly-TEST admin, log in, delete after.
const TEST_ADMIN_PHONE = "255700000909";
const TEST_ADMIN_PWD = `TEST-${Math.random().toString(36).slice(2)}-revcopy`;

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

async function api<T>(
  method: string,
  p: string,
  token?: string,
  body?: unknown
): Promise<T> {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json()) as Res<T>;
  if (!json.success || json.data === undefined) {
    throw new Error(`${method} ${p}: ${json.error ?? "no data"}`);
  }
  return json.data as T;
}

// ---- psql helpers (docker compose exec -T db psql; SQL on stdin) ----

function dbEnv(): { user: string; db: string } {
  const envText = readFileSync(path.join(REPO, ".env"), "utf8");
  const grab = (key: string) => {
    const m = envText.match(new RegExp(`^${key}=(.*)$`, "m"));
    if (!m) throw new Error(`Missing ${key} in .env`);
    return m[1].trim().replace(/^["']|["']$/g, "");
  };
  return { user: grab("POSTGRES_USER"), db: grab("POSTGRES_DB") };
}

/** Run SQL, return all rows as tab-separated lines (no secrets printed). */
function psql(sql: string): string[] {
  const { user, db } = dbEnv();
  const out = execFileSync(
    "docker",
    ["compose", "exec", "-T", "db", "psql", "-U", user, "-d", db, "-t", "-A", "-v", "ON_ERROR_STOP=1"],
    { input: sql, cwd: REPO, encoding: "utf8" }
  );
  return out.split("\n").filter((l) => l.length > 0);
}

function psqlScalar(sql: string): string {
  const lines = psql(sql);
  return lines[0] ?? "";
}

// ---- container file checks (against the running deploy, not host source) ----

function containerGrep(service: string, paths: string[], patterns: string[], ignoreCase = false): string[] {
  if (patterns.length === 0) return [];
  const flags = ignoreCase ? "-rliF" : "-rlF";
  const args = [
    "compose",
    "exec",
    "-T",
    service,
    "grep",
    flags,
    ...patterns.flatMap((p) => ["-e", p]),
    ...paths,
  ];
  const r = spawnSync("docker", args, { cwd: REPO, encoding: "utf8" });
  if (r.status === 1) return []; // grep: no match
  if (r.status !== 0) {
    throw new Error(`docker grep (${service}) failed: ${r.stderr || r.stdout}`);
  }
  return r.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
}

function containerGrepCount(service: string, file: string, pattern: string): number {
  const r = spawnSync("docker", ["compose", "exec", "-T", service, "grep", "-cF", "-e", pattern, file], {
    cwd: REPO,
    encoding: "utf8",
  });
  if (r.status === 1) return 0;
  if (r.status !== 0) throw new Error(`docker grep -c (${service}) failed: ${r.stderr || r.stdout}`);
  return Number(r.stdout.trim() || "0");
}

async function loginAdmin(): Promise<string> {
  const bcrypt = (await import("bcryptjs")).default;
  const hash = await bcrypt.hash(TEST_ADMIN_PWD, 10);
  psql(`
    DELETE FROM "User" WHERE phone = '${TEST_ADMIN_PHONE}';
    INSERT INTO "User" (id, phone, name, role, password, locale, "createdAt", "updatedAt")
    VALUES ('testrev_admin', '${TEST_ADMIN_PHONE}', 'TEST Admin RevenueCopy', 'ADMIN', '${hash}', 'en', now(), now());
  `);
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: TEST_ADMIN_PHONE, password: TEST_ADMIN_PWD }),
  });
  const json = (await res.json()) as Res<{ token: string }>;
  if (!json.success || !json.data?.token) throw new Error(`Admin login failed: ${json.error}`);
  return json.data.token;
}

type OverviewStats = { revenueToday: number; ordersToday: number };
type ModuleStats = Record<string, number>;
type MembershipPlan = {
  id: string;
  discountPercent: number;
  freeDelivery: boolean;
  badge: string | null;
};
type MembershipPreview = {
  message: string;
  pricing: { discountPercent: number; discountAmount: number; freeDelivery: boolean };
};

const FREE_DELIVERY_CLAIMS = [
  "free delivery",
  "usafiri bure",
  "uwasilishaji bure",
  "delivery perks",
];

function containsFreeDeliveryClaim(text: string): string | null {
  const lower = text.toLowerCase();
  for (const claim of FREE_DELIVERY_CLAIMS) {
    if (lower.includes(claim.toLowerCase())) return claim;
  }
  return null;
}

const WEB_CHUNKS = "/app/apps/web/.next/static/chunks";
const BOT_MESSAGES = "/app/packages/i18n/bot-messages.ts";
const BOT_HANDLERS = "/app/apps/bot/dist/handlers";

function webHas(patterns: string[], ignoreCase = false): boolean {
  return containerGrep("web", [WEB_CHUNKS], patterns, ignoreCase).length > 0;
}

function webChunkFiles(patterns: string[]): string[] {
  return containerGrep("web", [WEB_CHUNKS], patterns, false).map((p) => p.split("/").pop() ?? p);
}

function botMessagesHas(patterns: string[], ignoreCase = false): boolean {
  return containerGrep("bot", [BOT_MESSAGES], patterns, ignoreCase).length > 0;
}

async function main() {
  console.log(`🧪 Corrections tests — revenue-copy @ ${BASE}\n`);

  let token: string | null = null;

  try {
    token = await loginAdmin();
    console.log("🔐 Admin login OK\n");

    // =====================================================================
    // R1 — revenue tiles count only PAID orders
    // =====================================================================
    console.log("── R1: admin revenue tiles count only PAID orders ──");

    // Baseline BEFORE inserting the TEST matrix.
    const before = {
      overview: await api<OverviewStats>("GET", "/api/admin/stats", token),
      restaurant: await api<ModuleStats>("GET", "/api/admin/restaurant/stats", token),
      grocery: await api<ModuleStats>("GET", "/api/admin/grocery/stats", token),
    };

    // Clean any leftover TEST rows, then insert the matrix:
    //  A RESTAURANT PENDING   + payment PENDING                4000 -> must NOT count
    //  B RESTAURANT CONFIRMED + payment PAID                   5000 -> must count
    //  E RESTAURANT CANCELLED + payment PAID                   7000 -> must NOT count
    //  C GROCERY    PENDING   + no payment row                 3000 -> must NOT count
    //  D GROCERY    CONFIRMED + payment AWAITING_CONFIRMATION  6000 -> must NOT count
    //  F GROCERY    PENDING   + payment FAILED                 8000 -> must NOT count
    psql(`
      DELETE FROM "Payment" WHERE "orderId" LIKE 'testrev\\_%';
      DELETE FROM "Order" WHERE id LIKE 'testrev\\_%';
      DELETE FROM "User" WHERE phone LIKE 'TESTREV%';
      INSERT INTO "User" (id, phone, name, role, "createdAt", "updatedAt") VALUES ('testrev_user', 'TESTREV900001', 'TEST Revenue Copy', 'CUSTOMER', now(), now());
      INSERT INTO "Order" (id, "userId", module, status, total, subtotal, "deliveryFee", note, "paymentTiming", "createdAt", "updatedAt")
        VALUES
          ('testrev_ord_a', 'testrev_user', 'RESTAURANT', 'PENDING',   4000, 4000, 0, 'TEST revenue-copy matrix', 'PAY_NOW', now(), now()),
          ('testrev_ord_b', 'testrev_user', 'RESTAURANT', 'CONFIRMED', 5000, 5000, 0, 'TEST revenue-copy matrix', 'PAY_NOW', now(), now()),
          ('testrev_ord_e', 'testrev_user', 'RESTAURANT', 'CANCELLED', 7000, 7000, 0, 'TEST revenue-copy matrix', 'PAY_NOW', now(), now()),
          ('testrev_ord_c', 'testrev_user', 'GROCERY',    'PENDING',   3000, 3000, 0, 'TEST revenue-copy matrix', 'PAY_NOW', now(), now()),
          ('testrev_ord_d', 'testrev_user', 'GROCERY',    'CONFIRMED', 6000, 6000, 0, 'TEST revenue-copy matrix', 'PAY_NOW', now(), now()),
          ('testrev_ord_f', 'testrev_user', 'GROCERY',    'PENDING',   8000, 8000, 0, 'TEST revenue-copy matrix', 'PAY_NOW', now(), now());
      INSERT INTO "Payment" (id, "orderId", "userId", amount, method, status, "paidAt", "createdAt", "updatedAt")
        VALUES
          ('testrev_pay_a', 'testrev_ord_a', 'testrev_user', 4000, 'SNIPPE', 'PENDING',                 NULL,  now(), now()),
          ('testrev_pay_b', 'testrev_ord_b', 'testrev_user', 5000, 'SNIPPE', 'PAID',                    now(), now(), now()),
          ('testrev_pay_e', 'testrev_ord_e', 'testrev_user', 7000, 'SNIPPE', 'PAID',                    now(), now(), now()),
          ('testrev_pay_d', 'testrev_ord_d', 'testrev_user', 6000, 'SNIPPE', 'AWAITING_CONFIRMATION',   NULL,  now(), now()),
          ('testrev_pay_f', 'testrev_ord_f', 'testrev_user', 8000, 'SNIPPE', 'FAILED',                  NULL,  now(), now());
    `);
    console.log("  (TEST revenue matrix inserted: ids testrev_ord_a..f)");

    try {
      const after = {
        overview: await api<OverviewStats>("GET", "/api/admin/stats", token),
        restaurant: await api<ModuleStats>("GET", "/api/admin/restaurant/stats", token),
        grocery: await api<ModuleStats>("GET", "/api/admin/grocery/stats", token),
      };

      eq(
        "overview revenueToday delta counts only the PAID restaurant order (5000)",
        after.overview.revenueToday - before.overview.revenueToday,
        5000
      );
      eq(
        "restaurant revenueToday delta counts only the PAID order (5000; PENDING 4000, CANCELLED 7000 excluded)",
        after.restaurant["revenueToday"] - before.restaurant["revenueToday"],
        5000
      );
      eq(
        "grocery revenueToday delta is 0 (no payment 3000, AWAITING 6000, FAILED 8000 all excluded)",
        after.grocery["revenueToday"] - before.grocery["revenueToday"],
        0
      );
      eq(
        "restaurant ordersToday delta still counts all 3 order rows (order count unchanged)",
        after.restaurant["ordersToday"] - before.restaurant["ordersToday"],
        3
      );
      eq(
        "grocery ordersToday delta still counts all 3 order rows",
        after.grocery["ordersToday"] - before.grocery["ordersToday"],
        3
      );
      eq(
        "overview ordersToday delta counts all 6 TEST orders",
        after.overview.ordersToday - before.overview.ordersToday,
        6
      );

      // Ground truth: API value must equal a DB query with the required predicate.
      const gtOverview = Number(
        psqlScalar(
          `SELECT COALESCE(SUM(total),0) FROM "Order" o
           WHERE o."createdAt" >= date_trunc('day', now())
             AND o.status <> 'CANCELLED'
             AND EXISTS (SELECT 1 FROM "Payment" p WHERE p."orderId" = o.id AND p.status = 'PAID');`
        )
      );
      eq("overview revenueToday equals DB ground truth (paid-only predicate)", after.overview.revenueToday, gtOverview);
      const gtRestaurant = Number(
        psqlScalar(
          `SELECT COALESCE(SUM(total),0) FROM "Order" o
           WHERE o.module = 'RESTAURANT' AND o."createdAt" >= date_trunc('day', now())
             AND o.status <> 'CANCELLED'
             AND EXISTS (SELECT 1 FROM "Payment" p WHERE p."orderId" = o.id AND p.status = 'PAID');`
        )
      );
      eq("restaurant revenueToday equals DB ground truth", after.restaurant["revenueToday"], gtRestaurant);
      const gtGrocery = Number(
        psqlScalar(
          `SELECT COALESCE(SUM(total),0) FROM "Order" o
           WHERE o.module = 'GROCERY' AND o."createdAt" >= date_trunc('day', now())
             AND o.status <> 'CANCELLED'
             AND EXISTS (SELECT 1 FROM "Payment" p WHERE p."orderId" = o.id AND p.status = 'PAID');`
        )
      );
      eq("grocery revenueToday equals DB ground truth", after.grocery["revenueToday"], gtGrocery);
    } finally {
      psql(`
        DELETE FROM "Payment" WHERE "orderId" LIKE 'testrev\\_%';
        DELETE FROM "Order" WHERE id LIKE 'testrev\\_%';
        DELETE FROM "User" WHERE phone LIKE 'TESTREV%';
      `);
      const leftover = psqlScalar(`SELECT COUNT(*) FROM "Order" WHERE id LIKE 'testrev\\_%';`);
      eq("TEST revenue rows cleaned up", Number(leftover), 0);
    }

    // =====================================================================
    // M1 — membership promises only the product discount, no free delivery
    // =====================================================================
    console.log("\n── M1: membership copy = product discount only (no free delivery) ──");

    for (const locale of ["en", "sw"] as const) {
      const setup = await api<{ plans: MembershipPlan[] }>(
        "GET",
        `/api/grocery/store/membership?locale=${locale}`
      );
      check(
        `membership setup (${locale}) returns both plans`,
        Array.isArray(setup.plans) && setup.plans.length >= 2
      );
      for (const plan of setup.plans) {
        eq(`plan ${plan.id} (${locale}) freeDelivery is false`, plan.freeDelivery, false);
        const claim = plan.badge ? containsFreeDeliveryClaim(plan.badge) : null;
        check(
          `plan ${plan.id} (${locale}) badge has no free-delivery claim`,
          claim === null,
          claim ? `badge="${plan.badge}"` : ""
        );
        check(
          `plan ${plan.id} (${locale}) badge mentions the discount only`,
          !!plan.badge && /^(Save|Okoa) \d+%$/.test(plan.badge),
          `badge="${plan.badge}"`
        );
      }
    }

    // Basket preview pricing message (needs 12 distinct real products, read-only)
    const products = await api<{ id: string }[]>("GET", "/api/grocery/products");
    const ids = [...new Set(products.map((p) => p.id))].slice(0, 12);
    check("enough catalog products for a membership basket preview", ids.length === 12, `got ${ids.length}`);
    const basket = ids.map((productId) => ({ productId, quantity: 1 }));
    for (const locale of ["en", "sw"] as const) {
      const preview = await api<MembershipPreview>(
        "POST",
        `/api/grocery/store/membership/preview?locale=${locale}`,
        undefined,
        { plan: "MONTHLY", defaultBasket: basket }
      );
      const claim = containsFreeDeliveryClaim(preview.message);
      check(
        `membership basket preview (${locale}) has no free-delivery claim`,
        claim === null,
        claim ? `message="${preview.message}"` : ""
      );
      check(
        `membership basket preview (${locale}) still promises the discount`,
        /5% off/.test(preview.message) || /punguzo 5%/.test(preview.message),
        `message="${preview.message}"`
      );
      eq(`membership basket preview (${locale}) pricing.freeDelivery is false`, preview.pricing.freeDelivery, false);
    }

    // Bot-side copy (bot container serves packages/i18n + compiled handlers)
    const botOldPatterns = [
      "save 5% + free delivery",
      "okoa 5% + uwasilishaji bure",
      "discount + delivery perks",
      "punguzo + usafiri",
      "Uwasilishaji BURE",
      "FREE delivery",
      "free delivery on membership",
    ];
    const botOldHits = containerGrep("bot", [BOT_MESSAGES, BOT_HANDLERS], botOldPatterns);
    check(
      "bot runtime has no membership free-delivery strings (i18n + compiled handlers)",
      botOldHits.length === 0,
      botOldHits.join(", ")
    );
    check(
      "bot runtime membership plan menu promises discount only (EN + SW)",
      containerGrepCount("bot", BOT_MESSAGES, "2️⃣ Monthly — save 5%") === 1 &&
        containerGrepCount("bot", BOT_MESSAGES, "2️⃣ Kila mwezi — okoa 5%") === 1 &&
        containerGrepCount("bot", BOT_MESSAGES, "+ free delivery") === 0 &&
        containerGrepCount("bot", BOT_MESSAGES, "+ uwasilishaji bure") === 0
    );
    check(
      "bot runtime serves the discount-only membership basket hint (EN + SW)",
      containerGrepCount("bot", BOT_MESSAGES, "for membership (discount)") === 1 &&
        containerGrepCount("bot", BOT_MESSAGES, "kwa uanachama (punguzo)") === 1
    );

    // Web build has no membership free-delivery claims
    const webOldFree = containerGrep(
      "web",
      [WEB_CHUNKS],
      [
        "Free delivery on membership orders",
        "Uwasilishaji bure kwa oda za uanachama",
        "Save 5% + free delivery",
        "Okoa 5% + uwasilishaji bure",
        "Save 3% + free delivery",
        "Okoa 3% + uwasilishaji bure",
        "✓ Free delivery",
        "✓ Uwasilishaji bure",
        "discount + delivery perks",
        "punguzo + usafiri",
      ],
      true
    );
    check(
      "web build has no membership free-delivery claims",
      webOldFree.length === 0,
      webOldFree.join(", ")
    );
    check(
      "web build membership badges are discount-only (Save N% / Okoa N%)",
      webHas(["Save 5%", "Okoa 5%"])
    );
    check(
      "web build still keeps genuine delivery-threshold copy (Add ... more for free delivery)",
      webHas(["Add {amount} more for free delivery"])
    );

    // =====================================================================
    // C1 — support payment info: LOCKWOOD + current methods
    // =====================================================================
    console.log("\n── C1: support API shows LOCKWOOD and current payment info ──");

    const support = await api<{
      lipaNamba: string | null;
      lipaNambaName: string;
      whatsappUrl: string | null;
      phoneDisplay: string | null;
      botConnected: boolean;
    }>("GET", "/api/support");

    eq("support API lipaNambaName is LOCKWOOD", support.lipaNambaName, "LOCKWOOD");
    check("support API keeps the manual-fallback account number field", support.lipaNamba !== null);
    check("support API still returns whatsappUrl", !!support.whatsappUrl);

    const dbRow = psqlScalar(`SELECT value FROM "SystemSetting" WHERE key = 'lipa_namba_name';`);
    eq("SystemSetting lipa_namba_name row reads LOCKWOOD", dbRow, "LOCKWOOD");

    // Landing showcase payment details (real route: /api/bot/showcase)
    for (const locale of ["en", "sw"] as const) {
      const showcase = await api<{
        payment: { lipaNamba: string; lipaNambaName: string; steps: string };
        features: { title: string; text: string }[];
      }>("GET", `/api/bot/showcase?locale=${locale}`);
      eq(`bot showcase (${locale}) payment account name is LOCKWOOD`, showcase.payment.lipaNambaName, "LOCKWOOD");
      check(
        `bot showcase (${locale}) payment steps teach mobile-money push + PIN`,
        locale === "en"
          ? /mobile-money PIN/i.test(showcase.payment.steps)
          : /PIN ya mobile money/i.test(showcase.payment.steps),
        showcase.payment.steps
      );
      check(
        `bot showcase (${locale}) payment steps do not teach Lipa Namba`,
        !/lipa namba/i.test(showcase.payment.steps),
        showcase.payment.steps
      );
      check(
        `bot showcase (${locale}) Order & pay feature does not teach Lipa Namba`,
        showcase.features.every((f) => !/lipa namba/i.test(f.text))
      );
    }

    // Web build serves the new support card copy in both languages
    check(
      "web build contains the How-to-pay card copy (EN + SW headings)",
      webHas(["How to pay"]) && webHas(["Jinsi ya kulipa"])
    );
    check(
      "web build How-to-pay card teaches USSD push + PIN then manual fallback with LOCKWOOD (EN + SW)",
      webHas(["you'll get a mobile-money payment request (USSD push) on your phone"]) &&
        webHas(["utapokea ombi la malipo la mobile money (USSD push) kwenye simu yako"]) &&
        webHas(["account name: LOCKWOOD"]) &&
        webHas(["jina la akaunti: LOCKWOOD"])
    );
    const oldLipaCard = containerGrep(
      "web",
      [WEB_CHUNKS],
      [
        "Pay with Lipa Namba",
        "Lipa kwa Lipa Namba",
        "Copy Lipa Namba number",
        "Nakili namba ya Lipa Namba",
        "Lipa Namba number",
      ]
    );
    check(
      "storefront chunks no longer advertise the Lipa Namba card or manual-page labels",
      oldLipaCard.length === 0,
      oldLipaCard.join(", ")
    );

    // =====================================================================
    // C2 — FAQ / landing / bot payment copy describes the current flow
    // =====================================================================
    console.log("\n── C2: FAQ and landing copy teach the push->PIN flow ──");

    check(
      "new FAQ2a EN in web build (push + PIN + manual fallback LOCKWOOD)",
      webHas([
        "Place your order and you'll get a mobile-money payment request (USSD push) on your phone",
        "we'll give you manual payment instructions (account name: LOCKWOOD)",
      ])
    );
    check(
      "new FAQ2a SW in web build (push + PIN + manual fallback LOCKWOOD)",
      webHas([
        "Weka oda, kisha utapokea ombi la malipo la mobile money (USSD push) kwenye simu yako",
        "tutakupa maelekezo ya kulipa kwa njia ya kawaida (jina la akaunti: LOCKWOOD)",
      ])
    );
    check(
      "new FAQ5a EN/SW in web build describes paying via push or manual instructions",
      webHas(["approve the mobile-money push on your phone or use the manual instructions we send you"]) &&
        webHas(["idhinisha ombi la malipo la mobile money kwenye simu yako au tumia maelekezo ya kulipa tutakayokutumia"])
    );
    check(
      "new how3Text EN/SW in web build describes push + PIN",
      webHas(["Approve the mobile-money push on your phone with your PIN"]) &&
        webHas(["Idhinisha ombi la malipo la mobile money kwenye simu yako kwa PIN yako"])
    );
    check(
      "new quickSupportSub and rest/grocery hub copy in web build",
      webHas(["Help & payments"]) &&
        webHas(["Msaada & malipo"]) &&
        webHas(["mobile-money payment."]) &&
        webHas(["malipo kwa mobile money."])
    );
    check(
      "new landing hero badge and WhatsApp push mock in web build",
      webHas(["Save up to 5% with membership"]) &&
        webHas(["Okoa hadi 5% kwa uanachama"]) &&
        webHas(["Payment request sent"]) &&
        webHas(["Approved with my PIN"])
    );

    const oldCopy = containerGrep(
      "web",
      [WEB_CHUNKS],
      [
        "We use Lipa Namba (manual payment)",
        "Tunatumia Lipa Namba",
        "you must pay with Lipa Namba",
        "lazima ulipe kwa Lipa Namba",
        "Pay securely via Lipa Namba",
        "Lipa kwa Lipa Namba. Uanachama",
        "Help & Lipa Namba",
        "Msaada & Lipa Namba",
        "Lipa Namba before delivery",
        "Lipa Namba kabla ya mzigo",
        "pay via Lipa Namba",
        "lipa kwa Lipa Namba",
        "Lipa Namba / cash",
        "Lipa Namba / pesa taslimu",
        "Tuma reference ya M-Pesa / Lipa Namba",
        "Submit your M-Pesa / Lipa Namba reference",
        "We use Lipa Namba",
      ]
    );
    check(
      "old Lipa Namba FAQ/landing/payment copy removed from web build",
      oldCopy.length === 0,
      oldCopy.join(", ")
    );

    // Bot support message teaches the new flow
    check(
      "bot support message EN teaches push + PIN + manual fallback LOCKWOOD",
      containerGrepCount("bot", BOT_MESSAGES, "approve the mobile-money request we send to your phone") === 1 &&
        containerGrepCount("bot", BOT_MESSAGES, "manual payment instructions (account name: LOCKWOOD)") === 1
    );
    check(
      "bot support message SW teaches push + PIN + manual fallback LOCKWOOD",
      containerGrepCount("bot", BOT_MESSAGES, "idhinisha ombi la malipo litakalotumwa kwenye simu yako") === 1 &&
        containerGrepCount("bot", BOT_MESSAGES, "jina la akaunti: LOCKWOOD") === 1
    );

    // Remaining bot "Lipa Namba" mentions must be confined to the manual
    // payInstructions fallback rail (2 language lines), not support/FAQ/menus.
    const botLipaHits = containerGrep("bot", [BOT_MESSAGES], ["Lipa Namba"]);
    check(
      "remaining bot 'Lipa Namba' mentions are only the manual payInstructions rail (<=2 language lines)",
      botLipaHits.length === 1 && containerGrepCount("bot", BOT_MESSAGES, "Lipa Namba") <= 4,
      botLipaHits.join(", ")
    );

    // =====================================================================
    // Cleanup TEST admin
    // =====================================================================
    psql(`DELETE FROM "User" WHERE phone = '${TEST_ADMIN_PHONE}';`);
    const adminLeft = psqlScalar(`SELECT COUNT(*) FROM "User" WHERE phone = '${TEST_ADMIN_PHONE}';`);
    eq("TEST admin cleaned up", Number(adminLeft), 0);

    console.log("\n────────────────────────────────────────────");
    console.log(`PASSED: ${passed}  FAILED: ${failed}`);
    if (failures.length) {
      console.log("Failures:");
      for (const f of failures) console.log(`  - ${f}`);
    }
    if (failed > 0) process.exit(1);
  } finally {
    if (token) {
      try {
        psql(`
          DELETE FROM "Payment" WHERE "orderId" LIKE 'testrev\\_%';
          DELETE FROM "Order" WHERE id LIKE 'testrev\\_%';
          DELETE FROM "User" WHERE phone LIKE 'TESTREV%';
          DELETE FROM "User" WHERE phone = '${TEST_ADMIN_PHONE}';
        `);
      } catch {
        /* best effort cleanup */
      }
    }
  }
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
