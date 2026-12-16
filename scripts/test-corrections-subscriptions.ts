/**
 * Corrections tests — package "subscriptions" (S1, S2, S3).
 * Run: WEB_URL=http://127.0.0.1:3000 npx tsx scripts/test-corrections-subscriptions.ts
 *
 * Creates clearly-TEST rows (users id/phone prefixed TESTSUB/testsub, package
 * named "TEST Subscriptions ..."), exercises the real API + DB state, and
 * deletes every TEST row at the end. No WhatsApp sends: payment/order status
 * transitions are done directly in the TEST rows instead of calling the
 * notification-sending payment-confirm/order-status routes.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const BASE = process.env.WEB_URL ?? "http://localhost:3000";
const REPO = path.resolve(__dirname, "..");
const WEB_CHUNKS = "/app/apps/web/.next/static/chunks";

const TEST_ADMIN_ID = "testsub_admin";
const TEST_ADMIN_PHONE = "255700000911";
const TEST_ADMIN_PWD = `TEST-${Math.random().toString(36).slice(2)}-subs`;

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

function psql(sql: string): string[] {
  const { user, db } = dbEnv();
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
    DELETE FROM "Payment" WHERE "orderId" IN (SELECT id FROM "Order" WHERE "userId" LIKE 'testsub%');
    DELETE FROM "Payment" WHERE "userId" LIKE 'testsub%';
    DELETE FROM "OrderItem" WHERE "orderId" IN (SELECT id FROM "Order" WHERE "userId" LIKE 'testsub%');
    DELETE FROM "Order" WHERE "userId" LIKE 'testsub%';
    DELETE FROM "CheckoutIntent" WHERE "userId" LIKE 'testsub%';
    DELETE FROM "GrocerySubscription" WHERE "userId" LIKE 'testsub%';
    DELETE FROM "GroceryPackage" WHERE name LIKE 'TEST Subscriptions%';
    DELETE FROM "User" WHERE id LIKE 'testsub%' OR phone LIKE 'TESTSUB%';
  `);
}

function insertTestUser(id: string) {
  psql(`
    INSERT INTO "User" (id, phone, name, role, locale, "createdAt", "updatedAt")
    VALUES ('${id}', 'TESTSUB_${id}', 'TEST Subscriptions ${id}', 'CUSTOMER', 'en', now(), now());
  `);
}

async function loginTestAdmin(): Promise<string> {
  const bcrypt = (await import("bcryptjs")).default;
  const hash = await bcrypt.hash(TEST_ADMIN_PWD, 10);
  psql(`
    DELETE FROM "User" WHERE id = '${TEST_ADMIN_ID}' OR phone = '${TEST_ADMIN_PHONE}';
    INSERT INTO "User" (id, phone, name, role, password, locale, "createdAt", "updatedAt")
    VALUES ('${TEST_ADMIN_ID}', '${TEST_ADMIN_PHONE}', 'TEST Admin Subscriptions', 'ADMIN', '${hash}', 'en', now(), now());
  `);
  const { json } = await http<{ token: string }>("POST", "/api/auth/login", undefined, {
    phone: TEST_ADMIN_PHONE,
    password: TEST_ADMIN_PWD,
  });
  if (!json?.success || !json.data?.token) throw new Error(`Admin login failed: ${json?.error}`);
  return json.data.token;
}

// Next Saturday 09:00 UTC (container TZ is UTC, matching computeNextRunAt).
function nextSaturday09Utc(from = new Date()): Date {
  const d = new Date(
    Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), 9, 0, 0, 0)
  );
  let diff = (6 - d.getUTCDay() + 7) % 7;
  if (diff === 0 && d <= from) diff = 7;
  d.setUTCDate(d.getUTCDate() + diff);
  return d;
}

type CycleInfo = {
  lastDeliveredOrderId: string | null;
  lastDeliveredAt: string | null;
  nextCycleRunAt: string | null;
  nextCycleOrderId: string | null;
  nextCyclePaymentStatus: string | null;
  nextCyclePaid: boolean;
  nextCycleEdited: boolean;
  awaitingNextCycleDecision: boolean;
  nextCycleEditable: boolean;
  editableRunAt: string | null;
};

type SubDetail = {
  id: string;
  status: string;
  nextRunAt: string | null;
  nextDeliveryItems: { productId: string; quantity: number }[] | null;
  cycleInfo: CycleInfo;
};

async function main() {
  console.log(`🧪 Corrections tests — subscriptions (S1, S2, S3) @ ${BASE}\n`);
  cleanupTestData();
  let token = "";
  try {
    token = await loginTestAdmin();
    console.log("🔐 Admin login OK\n");

    const products = await api<{ id: string; name: string }[]>("GET", "/api/grocery/products");
    check("catalog has at least 2 grocery products for TEST package", products.length >= 2, `got ${products.length}`);
    if (products.length < 2) throw new Error("not enough products");
    const p0 = products[0].id;
    const p1 = products[1].id;

    const pkg = await api<{ id: string; name: string; orderCutoffHours: number }>(
      "POST",
      "/api/grocery/packages",
      token,
      {
        name: `TEST Subscriptions Weekly ${Date.now()}`,
        kind: "WEEKLY_BASKET",
        price: 10000,
        items: [
          { productId: p0, quantity: 1 },
          { productId: p1, quantity: 2 },
        ],
        orderCutoffHours: 12,
        active: true,
      }
    );
    check("created TEST grocery package", !!pkg.id, pkg.id);

    const createSub = async (userId: string, preferredDayOfWeek = 6) => {
      insertTestUser(userId);
      const r = await api<{
        subscription: { id: string; status: string; nextRunAt: string | null };
        checkoutIntentId: string;
      }>("POST", "/api/grocery/subscriptions", token, {
        userId,
        packageId: pkg.id,
        address: "TEST Address, DSM",
        preferredDayOfWeek,
      });
      return r;
    };

    // =====================================================================
    // S1 — live search in both basket editors
    // =====================================================================
    console.log("── S1: live product search in membership + enroll basket editors ──");

    const dashChunks = webChunksWith(["basket-product-search"]).filter((p) =>
      p.includes("/account/subscription/page-")
    );
    const enrollChunks = webChunksWith(["basket-product-search"]).filter((p) =>
      p.includes("/account/subscription/enroll/page-")
    );
    check(
      "dashboard bundle chunk ships basket-product-search testid",
      dashChunks.length > 0,
      dashChunks.join(", ")
    );
    check(
      "enroll bundle chunk ships basket-product-search testid",
      enrollChunks.length > 0,
      enrollChunks.join(", ")
    );
    check(
      "web build ships bilingual search copy (EN + SW placeholder/label/no-match)",
      webHasAll([
        "Search products in basket",
        "Tafuta bidhaa kwenye kikapu",
        "Search basket products",
        "Tafuta bidhaa za kikapu",
        "No products match your search.",
        "Hakuna bidhaa inayolingana na utafutaji wako.",
      ])
    );

    // =====================================================================
    // S2 — admin hard-delete of cancelled / pending subscriptions
    // =====================================================================
    console.log("\n── S2: admin DELETE subscriptions ──");

    {
      const userId = "testsub_user_s2";
      const created = await createSub(userId);
      const subId = created.subscription.id;
      eq("S2 sub starts PENDING_PAYMENT", created.subscription.status, "PENDING_PAYMENT");

      const active = await api<{ status: string }>(
        "PATCH",
        `/api/grocery/subscriptions/${subId}`,
        token,
        { status: "ACTIVE" }
      );
      eq("S2 sub set ACTIVE", active.status, "ACTIVE");

      const delivered = await api<{
        order: { id: string };
        payment: { id: string; status: string };
      }>("POST", `/api/grocery/subscriptions/${subId}/deliver`, token, {});
      const orderId = delivered.order.id;
      const paymentId = delivered.payment.id;
      eq("S2 linked order payment starts PENDING", delivered.payment.status, "PENDING");

      const delActive = await http<{ deleted: boolean; id: string }>(
        "DELETE",
        `/api/grocery/subscriptions/${subId}`,
        token
      );
      eq("DELETE ACTIVE subscription refused with 409", delActive.status, 409);
      check(
        "DELETE ACTIVE error tells admin to cancel first",
        delActive.json?.error === "Sitisha usajili kwanza kabla ya kufuta",
        String(delActive.json?.error)
      );
      eq(
        "ACTIVE subscription row still exists after refused delete",
        Number(psqlScalar(`SELECT count(*) FROM "GrocerySubscription" WHERE id = '${subId}';`)),
        1
      );

      const paused = await api<{ status: string }>(
        "POST",
        `/api/grocery/subscriptions/${subId}/pause`,
        token,
        { weeks: 1 }
      );
      eq("S2 sub paused", paused.status, "PAUSED");
      const delPaused = await http<{ deleted: boolean }>(
        "DELETE",
        `/api/grocery/subscriptions/${subId}`,
        token
      );
      eq("DELETE PAUSED subscription refused with 409", delPaused.status, 409);

      const cancelled = await api<{ status: string }>(
        "POST",
        `/api/grocery/subscriptions/${subId}/cancel`,
        token,
        {}
      );
      eq("customer-cancel route sets CANCELLED", cancelled.status, "CANCELLED");

      const unconsumedIntents = Number(
        psqlScalar(
          `SELECT count(*) FROM "CheckoutIntent" WHERE "userId" = '${userId}'
             AND "consumedAt" IS NULL AND payload->>'subscriptionId' = '${subId}';`
        )
      );
      check("S2 has an unconsumed checkout intent to expire", unconsumedIntents >= 1, `got ${unconsumedIntents}`);

      const delCancelled = await http<{ deleted: boolean; id: string }>(
        "DELETE",
        `/api/grocery/subscriptions/${subId}`,
        token
      );
      eq("DELETE CANCELLED subscription returns 200", delCancelled.status, 200);
      eq("DELETE response deleted=true", delCancelled.json?.data?.deleted, true);
      eq(
        "subscription row hard-deleted from DB",
        Number(psqlScalar(`SELECT count(*) FROM "GrocerySubscription" WHERE id = '${subId}';`)),
        0
      );
      eq(
        "historical order kept with subscriptionId null",
        Number(
          psqlScalar(
            `SELECT count(*) FROM "Order" WHERE id = '${orderId}' AND "subscriptionId" IS NULL;`
          )
        ),
        1
      );
      eq(
        "historical order payment kept",
        Number(psqlScalar(`SELECT count(*) FROM "Payment" WHERE id = '${paymentId}';`)),
        1
      );
      eq(
        "linked checkout intents expired on delete",
        Number(
          psqlScalar(
            `SELECT count(*) FROM "CheckoutIntent" WHERE "userId" = '${userId}'
               AND "consumedAt" IS NULL AND payload->>'subscriptionId' = '${subId}'
               AND "expiresAt" <= now();`
          )
        ),
        unconsumedIntents
      );
      const delAgain = await http<{ deleted: boolean }>(
        "DELETE",
        `/api/grocery/subscriptions/${subId}`,
        token
      );
      eq("DELETE already-deleted subscription returns 404", delAgain.status, 404);

      const all = await api<{ id: string }[]>("GET", "/api/grocery/subscriptions?all=1", token);
      check(
        "deleted subscription absent from admin list",
        !all.some((s) => s.id === subId)
      );
    }

    {
      const userId = "testsub_user_s2b";
      const created = await createSub(userId);
      const subId = created.subscription.id;
      const delPending = await http<{ deleted: boolean; id: string }>(
        "DELETE",
        `/api/grocery/subscriptions/${subId}`,
        token
      );
      eq("DELETE PENDING_PAYMENT subscription returns 200", delPending.status, 200);
      eq("PENDING_PAYMENT row hard-deleted", delPending.json?.data?.deleted, true);
      eq(
        "PENDING_PAYMENT subscription absent from DB",
        Number(psqlScalar(`SELECT count(*) FROM "GrocerySubscription" WHERE id = '${subId}';`)),
        0
      );
    }

    const adminChunks = webChunksWith(["delete-subscription-"]).filter((p) =>
      p.includes("/admin/grocery/subscriptions/page-")
    );
    check(
      "admin subscriptions chunk ships delete-subscription-<id> testid",
      adminChunks.length > 0,
      adminChunks.join(", ")
    );
    check(
      "web build has admin success/error notice classes and delete copy (EN + SW)",
      webHasAll([
        "admin-success",
        "admin-error",
        "Permanently delete subscription for",
        "Futa kabisa usajili",
        "Subscription deleted",
        "Usajili umefutwa",
      ])
    );

    // =====================================================================
    // S3 — next-cycle update flow
    // =====================================================================
    console.log("\n── S3: next-cycle basket update + prepay flow ──");

    const nextSat = nextSaturday09Utc();
    const prevSat = new Date(nextSat.getTime() - 7 * 24 * 3600 * 1000);

    // S3a: delivered order -> prompt -> edit next cycle -> prepay -> paid
    let s3aSubId = "";
    let s3aOrderId = "";
    {
      const userId = "testsub_user_s3a";
      const created = await createSub(userId);
      s3aSubId = created.subscription.id;
      eq("S3a sub starts PENDING_PAYMENT", created.subscription.status, "PENDING_PAYMENT");
      eq(
        "S3a sub nextRunAt is next Saturday 09:00 UTC",
        created.subscription.nextRunAt,
        nextSat.toISOString()
      );
      await api("PATCH", `/api/grocery/subscriptions/${s3aSubId}`, token, { status: "ACTIVE" });

      const delivered = await api<{ order: { id: string }; payment: { id: string } }>(
        "POST",
        `/api/grocery/subscriptions/${s3aSubId}/deliver`,
        token,
        {}
      );
      s3aOrderId = delivered.order.id;
      // Simulate completed delivery last Saturday with confirmed payment.
      psql(`
        UPDATE "Order" SET status = 'DELIVERED', "scheduledFor" = '${prevSat.toISOString()}', "updatedAt" = now()
          WHERE id = '${s3aOrderId}';
        UPDATE "Payment" SET status = 'PAID', "paidAt" = now() WHERE "orderId" = '${s3aOrderId}';
      `);

      const detail = await api<SubDetail>("GET", `/api/grocery/subscriptions/${s3aSubId}`, token);
      const ci = detail.cycleInfo;
      eq("S3a cycleInfo.lastDeliveredOrderId is delivered order", ci.lastDeliveredOrderId, s3aOrderId);
      eq("S3a awaitingNextCycleDecision true after delivery", ci.awaitingNextCycleDecision, true);
      eq("S3a nextCyclePaid false before payment", ci.nextCyclePaid, false);
      eq("S3a nextCycleEdited false before edit", ci.nextCycleEdited, false);
      eq("S3a nextCycleRunAt is next Saturday", ci.nextCycleRunAt, nextSat.toISOString());
      eq("S3a nextCycleEditable true (next cutoff not passed)", ci.nextCycleEditable, true);
      eq("S3a editableRunAt targets next cycle", ci.editableRunAt, nextSat.toISOString());

      const upcoming = await api<{
        nextRunAt: string;
        canEditBasket: boolean;
        items: { productId: string; quantity: number }[];
        cycleInfo: CycleInfo;
      }>("GET", `/api/grocery/subscriptions/${s3aSubId}/upcoming`, token);
      eq("S3a upcoming.nextRunAt targets next cycle", upcoming.nextRunAt, nextSat.toISOString());
      eq("S3a upcoming.canEditBasket true", upcoming.canEditBasket, true);
      eq("S3a upcoming.cycleInfo awaiting true", upcoming.cycleInfo.awaitingNextCycleDecision, true);

      const list = await api<{ id: string; cycleInfo?: CycleInfo }[]>(
        "GET",
        `/api/grocery/subscriptions?userId=${userId}`,
        token
      );
      const listItem = list.find((s) => s.id === s3aSubId);
      eq("S3a list endpoint attaches cycleInfo", listItem?.cycleInfo?.awaitingNextCycleDecision, true);

      const newItems = [{ productId: p1, quantity: 3 }];
      const patched = await api<SubDetail>(
        "PATCH",
        `/api/grocery/subscriptions/${s3aSubId}/basket`,
        token,
        { items: newItems }
      );
      check(
        "S3a PATCH basket after delivery saves nextDeliveryItems",
        Array.isArray(patched.nextDeliveryItems) &&
          patched.nextDeliveryItems[0]?.productId === p1 &&
          Number(patched.nextDeliveryItems[0]?.quantity) === 3,
        JSON.stringify(patched.nextDeliveryItems)
      );
      eq("S3a PATCH basket advances nextRunAt to next cycle", patched.nextRunAt, nextSat.toISOString());

      const afterEdit = await api<SubDetail>("GET", `/api/grocery/subscriptions/${s3aSubId}`, token);
      eq("S3a awaiting false once next cycle edited", afterEdit.cycleInfo.awaitingNextCycleDecision, false);
      eq("S3a nextCycleEdited true after PATCH", afterEdit.cycleInfo.nextCycleEdited, true);
      eq("S3a nextCyclePaid still false", afterEdit.cycleInfo.nextCyclePaid, false);

      const upcomingAfterEdit = await api<{
        items: { productId: string; quantity: number }[];
      }>("GET", `/api/grocery/subscriptions/${s3aSubId}/upcoming`, token);
      eq(
        "S3a upcoming items reflect edited next-cycle basket",
        upcomingAfterEdit.items[0]?.productId === p1 && Number(upcomingAfterEdit.items[0]?.quantity) === 3,
        true
      );

      const prepay = await api<{
        order: { id: string; scheduledFor: string; subscriptionId: string | null };
        payment: { status: string };
        skipped: boolean;
      }>("POST", `/api/grocery/subscriptions/${s3aSubId}/prepay`, token, {});
      eq("S3a prepay creates order (skipped=false)", prepay.skipped, false);
      eq("S3a prepay order scheduledFor next cycle", prepay.order.scheduledFor, nextSat.toISOString());
      eq("S3a prepay order linked to subscription", prepay.order.subscriptionId, s3aSubId);

      const orderItemRows = psql(
        `SELECT "productId" || ':' || quantity::float8 FROM "OrderItem" WHERE "orderId" = '${prepay.order.id}';`
      );
      check(
        "S3a prepay order uses edited basket (p1 qty 3)",
        orderItemRows.length === 1 && orderItemRows[0] === `${p1}:3`,
        orderItemRows.join(",")
      );

      const prepayAgain = await api<{
        order: { id: string };
        skipped: boolean;
      }>("POST", `/api/grocery/subscriptions/${s3aSubId}/prepay`, token, {});
      eq("S3a second prepay is idempotent (skipped=true)", prepayAgain.skipped, true);
      eq("S3a second prepay returns same order", prepayAgain.order.id, prepay.order.id);

      psql(
        `UPDATE "Payment" SET status = 'PAID', "paidAt" = now() WHERE "orderId" = '${prepay.order.id}';`
      );
      const afterPay = await api<SubDetail>("GET", `/api/grocery/subscriptions/${s3aSubId}`, token);
      eq("S3a nextCyclePaid true after next cycle payment", afterPay.cycleInfo.nextCyclePaid, true);
      eq("S3a awaiting false when next cycle paid", afterPay.cycleInfo.awaitingNextCycleDecision, false);
      eq(
        "S3a nextCycleOrderId points to paid order",
        afterPay.cycleInfo.nextCycleOrderId,
        prepay.order.id
      );
      eq("S3a nextCyclePaymentStatus PAID", afterPay.cycleInfo.nextCyclePaymentStatus, "PAID");
    }

    // S3b: between cutoff and delivery edits stay locked; after delivery day passes they target next cycle
    {
      const userId = "testsub_user_s3b";
      const created = await createSub(userId);
      const subId = created.subscription.id;
      await api("PATCH", `/api/grocery/subscriptions/${subId}`, token, { status: "ACTIVE" });
      const soon = new Date(Date.now() + 6 * 3600 * 1000).toISOString();
      await api("PATCH", `/api/grocery/subscriptions/${subId}`, token, { nextRunAt: soon });

      const upcoming = await api<{ canEditBasket: boolean; cycleInfo: CycleInfo }>(
        "GET",
        `/api/grocery/subscriptions/${subId}/upcoming`,
        token
      );
      eq("S3b edits locked inside cutoff window", upcoming.canEditBasket, false);
      eq("S3b nextCycleEditable false inside cutoff", upcoming.cycleInfo.nextCycleEditable, false);
      const lockedPatch = await http<SubDetail>(
        "PATCH",
        `/api/grocery/subscriptions/${subId}/basket`,
        token,
        { items: [{ productId: p0, quantity: 1 }] }
      );
      eq("S3b PATCH basket inside cutoff rejected (400)", lockedPatch.status, 400);
      check(
        "S3b cutoff rejection message preserved",
        String(lockedPatch.json?.error).includes("Muda wa kubadilisha kikapu umepita"),
        String(lockedPatch.json?.error)
      );

      // Delivery day passed (no delivered order yet) -> target next cycle.
      await api("PATCH", `/api/grocery/subscriptions/${subId}`, token, {
        nextRunAt: prevSat.toISOString(),
      });
      const pastUpcoming = await api<{
        nextRunAt: string;
        canEditBasket: boolean;
        cycleInfo: CycleInfo;
      }>("GET", `/api/grocery/subscriptions/${subId}/upcoming`, token);
      eq(
        "S3b after delivery day passed nextRunAt targets next Saturday",
        pastUpcoming.nextRunAt,
        nextSat.toISOString()
      );
      eq("S3b after delivery day passed edits editable", pastUpcoming.canEditBasket, true);
      eq(
        "S3b after delivery day passed editableRunAt next Saturday",
        pastUpcoming.cycleInfo.editableRunAt,
        nextSat.toISOString()
      );
      const pastEdit = await api<SubDetail>(
        "PATCH",
        `/api/grocery/subscriptions/${subId}/basket`,
        token,
        { items: [{ productId: p0, quantity: 2 }] }
      );
      eq(
        "S3b PATCH after delivery day passed advances stale nextRunAt to next cycle",
        pastEdit.nextRunAt,
        nextSat.toISOString()
      );
    }

    // S3c: prompt stays while next-cycle order unpaid, disappears when paid (no basket edit)
    {
      const userId = "testsub_user_s3c";
      const created = await createSub(userId);
      const subId = created.subscription.id;
      await api("PATCH", `/api/grocery/subscriptions/${subId}`, token, { status: "ACTIVE" });
      const delivered = await api<{ order: { id: string } }>(
        "POST",
        `/api/grocery/subscriptions/${subId}/deliver`,
        token,
        {}
      );
      psql(`
        UPDATE "Order" SET status = 'DELIVERED', "scheduledFor" = '${prevSat.toISOString()}', "updatedAt" = now()
          WHERE id = '${delivered.order.id}';
        UPDATE "Payment" SET status = 'PAID', "paidAt" = now() WHERE "orderId" = '${delivered.order.id}';
      `);

      const before = await api<SubDetail>("GET", `/api/grocery/subscriptions/${subId}`, token);
      eq("S3c prompt true after delivery (unpaid/unedited)", before.cycleInfo.awaitingNextCycleDecision, true);

      const prepay = await api<{
        order: { id: string; scheduledFor: string };
        payment: { status: string };
        skipped: boolean;
      }>("POST", `/api/grocery/subscriptions/${subId}/prepay`, token, {});
      eq("S3c prepay for delivered subscription creates next order", prepay.skipped, false);
      eq("S3c prepay scheduledFor next cycle", prepay.order.scheduledFor, nextSat.toISOString());
      eq("S3c prepay payment PENDING", prepay.payment.status, "PENDING");

      const pending = await api<SubDetail>("GET", `/api/grocery/subscriptions/${subId}`, token);
      eq("S3c prompt still true while next order unpaid", pending.cycleInfo.awaitingNextCycleDecision, true);
      eq("S3c nextCyclePaid false while unpaid", pending.cycleInfo.nextCyclePaid, false);

      psql(
        `UPDATE "Payment" SET status = 'PAID', "paidAt" = now() WHERE "orderId" = '${prepay.order.id}';`
      );
      const paid = await api<SubDetail>("GET", `/api/grocery/subscriptions/${subId}`, token);
      eq("S3c prompt false once next cycle paid", paid.cycleInfo.awaitingNextCycleDecision, false);
      eq("S3c nextCyclePaid true once paid", paid.cycleInfo.nextCyclePaid, true);
    }

    // UI bundle markers / bilingual copy for S3
    console.log("  (checking built web bundle markers for S3 UI)");
    check(
      "dashboard chunk ships next-cycle testids and headline action markers",
      webHasAll([
        "next-cycle-block",
        "next-cycle-prompt",
        "pay-next-delivery",
        "change-products-next",
        "pay-after-edit-offer",
        "pay-next-after-edit",
      ])
    );
    check(
      "web build ships required EN/SW next-cycle copy",
      webHasAll([
        "Pay for next delivery (constantly)",
        "Lipa delivery ijayo (kila mara)",
        "Change or add products in your package then pay",
        "Badilisha au ongeza bidhaa kwenye kifurushi chako kisha lipa",
        "Would you like to change your products for the next delivery?",
        "Je, ungependa kubadilisha bidhaa zako kwa delivery ijayo?",
      ])
    );
  } catch (e) {
    failed++;
    failures.push(`FATAL: ${e instanceof Error ? e.message : e}`);
    console.error("❌ FATAL:", e);
  } finally {
    cleanupTestData();
    const leftovers = Number(
      psqlScalar(
        `SELECT (SELECT count(*) FROM "GrocerySubscription" WHERE "userId" LIKE 'testsub%')
              + (SELECT count(*) FROM "GroceryPackage" WHERE name LIKE 'TEST Subscriptions%')
              + (SELECT count(*) FROM "Order" WHERE "userId" LIKE 'testsub%')
              + (SELECT count(*) FROM "CheckoutIntent" WHERE "userId" LIKE 'testsub%')
              + (SELECT count(*) FROM "User" WHERE id LIKE 'testsub%' OR phone LIKE 'TESTSUB%');`
      )
    );
    eq("all TEST subscriptions data cleaned up", leftovers, 0);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failures.length) {
    console.log("\nFailures:");
    for (const f of failures) console.log(` - ${f}`);
  }
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
