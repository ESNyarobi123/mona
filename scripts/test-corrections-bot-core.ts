/**
 * bot-core corrections tests (B1 stability+sessions, B2 forgot-password honesty,
 * B3 admin notifications, B4 payment flow UX).
 *
 * Run (from repo root, BOT_SHARED_SECRET must be in env — do NOT print it):
 *   set -a; source .env; set +a; \
 *   WEB_URL=http://127.0.0.1:3000 BOT_URL=http://127.0.0.1:4000 \
 *   npx tsx scripts/test-corrections-bot-core.ts
 *
 * Safety: never sends a real WhatsApp message. The live bot bridge is only hit
 * with auth-NEGATIVE probes (no secret => 401, nothing sent). Every positive
 * notification-path test runs against a local stub transport on port 4598.
 * All records created are TEST-marked and cleaned up (ids dumped to
 * /tmp/monana-botcore-test-ids.json for targeted psql removal).
 */
const BASE = process.env.WEB_URL ?? "http://127.0.0.1:3000";
const LIVE_BOT = process.env.BOT_URL ?? "http://127.0.0.1:4000";
const STUB_PORT = 4598;

// ——— env must be set BEFORE the dynamic imports below (module-load-time reads) ———
process.env.API_BASE_URL = "http://127.0.0.1:3000/api"; // bot api.service + session-store
process.env.BOT_URL = `http://127.0.0.1:${STUB_PORT}`; // notifications -> stub transport
if (!process.env.BOT_SHARED_SECRET) {
  console.error("FATAL: BOT_SHARED_SECRET missing from env (source .env first)");
  process.exit(2);
}
const SECRET = process.env.BOT_SHARED_SECRET;

const BOT_HEADERS = {
  "Content-Type": "application/json",
  "x-monana-channel": "WHATSAPP",
  "x-monana-bot-secret": SECRET,
};

const TEST_PHONE = "255700000901"; // bot customer (WhatsApp number)
const TEST_PHONE_2 = "255700000902"; // restore test
const TEST_PAYER = "255700000903"; // alternate payer number
const IDS_FILE = "/tmp/monana-botcore-test-ids.json";

type Res<T> = { success: boolean; data?: T; error?: string };
let passed = 0;
let failed = 0;
const failures: string[] = [];

// Host-side prisma needs a host-reachable DATABASE_URL. A throwaway TCP forwarder
// container (started by the runner on the compose network, 127.0.0.1:5544 -> db:5432)
// provides it; credentials come from the sourced .env and are never printed.
const PGUSER = process.env.POSTGRES_USER;
const PGPASS = process.env.POSTGRES_PASSWORD;
const PGDB = process.env.POSTGRES_DB;
if (!PGUSER || !PGPASS || !PGDB) {
  console.error("FATAL: POSTGRES_USER/POSTGRES_PASSWORD/POSTGRES_DB missing (source .env)");
  process.exit(2);
}
process.env.DATABASE_URL = `postgresql://${encodeURIComponent(PGUSER)}:${encodeURIComponent(PGPASS)}@127.0.0.1:5544/${PGDB}?connection_limit=5`;

function ok(name: string, detail = "") {
  passed += 1;
  console.log(`  PASS ${name}${detail ? ` — ${detail}` : ""}`);
}
function bad(name: string, err: unknown) {
  failed += 1;
  const msg = err instanceof Error ? err.message : String(err);
  failures.push(`${name}: ${msg}`);
  console.log(`  FAIL ${name} — ${msg}`);
}
async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS ${name}`);
  } catch (err) {
    bad(name, err);
  }
}
function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(msg);
}

async function http(
  method: string,
  url: string,
  headers: Record<string, string> = {},
  body?: unknown
): Promise<{ status: number; json: Res<unknown> & Record<string, unknown> }> {
  const res = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60000),
  });
  const json = (await res.json().catch(() => ({}))) as Res<unknown> & Record<string, unknown>;
  return { status: res.status, json };
}

// ——— stub transport for unit tests (replaces the live bot) ———
import http2 from "node:http";
type Capture = { path: string; phone?: string; text?: string; headers: http2.IncomingHttpHeaders };
const stubCaptures: Capture[] = [];
let stubMode: "ok" | "fail503" | "fail400" = "ok";
let stubHits = 0;
let stubServer: http2.Server;

function startStub(): Promise<void> {
  stubServer = http2.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      stubHits += 1;
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(raw || "{}");
      } catch {
        /* ignore */
      }
      stubCaptures.push({ path: req.url ?? "", phone: parsed.phone as string, text: parsed.text as string, headers: req.headers });
      if (stubMode === "ok") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: true }));
      } else if (stubMode === "fail503") {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: false, error: "stub down" }));
      } else {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: false, error: "bad request" }));
      }
    });
  });
  return new Promise((resolve) => stubServer.listen(STUB_PORT, "127.0.0.1", resolve));
}

async function main() {
  const fs = await import("node:fs");
  const createdIds: Record<string, string[]> = {
    userIds: [],
    orderIds: [],
    intentIds: [],
    paymentIds: [],
    adminPhones: [],
    phones: [TEST_PHONE, TEST_PHONE_2],
  };
  const writeIds = () => fs.writeFileSync(IDS_FILE, JSON.stringify(createdIds, null, 2));

  await startStub();
  console.log(`\n== bot-core corrections tests (stub transport on :${STUB_PORT}) ==\n`);

  // Dynamic imports AFTER env setup (BOT_URL/API_BASE_URL are module-load-time).
  const { sendMessage, notifyAdmin } = await import("../services/notifications/index");
  const settings = await import("@monana/settings");
  const { prisma } = await import("@monana/db");
  const { handleMessage } = await import("../apps/bot/src/handlers/order.handler");
  const session = await import("../apps/bot/src/services/session.service");
  const botApi = await import("../apps/bot/src/services/api.service");
  const { botMessage } = await import("@monana/i18n");

  type Reply = (text: string) => Promise<void>;
  const lastReplies: string[] = [];
  const replyCollector: Reply = async (text) => {
    lastReplies.push(text);
  };
  function drive(text: string, phone = TEST_PHONE) {
    lastReplies.length = 0;
    return handleMessage({ from: `${phone}@s.whatsapp.net`, phone, text }, replyCollector);
  }
  const repliesInclude = (needle: string) =>
    lastReplies.some((r) => r.includes(needle));

  // ——————————————————————————————
  console.log("— B2/B3 unit: sendMessage retry/backoff via stub transport —");

  await test("sendMessage: 3x transient 503 => false after exactly 3 attempts", async () => {
    stubMode = "fail503";
    stubHits = 0;
    stubCaptures.length = 0;
    const sent = await sendMessage("0712 345 678", "TEST msg");
    assert(sent === false, `expected false, got ${sent}`);
    assert(stubHits === 3, `expected 3 attempts, got ${stubHits}`);
    const cap = stubCaptures[stubCaptures.length - 1];
    assert(cap.phone === "255712345678", `phone not normalized: got ${cap.phone}`);
    assert(
      cap.headers["x-bot-shared-secret"] === SECRET,
      "x-bot-shared-secret header missing on /send"
    );
  });
  await test("sendMessage: 503,503 then 200 => true on 3rd attempt (retry recovers)", async () => {
    stubMode = "fail503";
    stubHits = 0;
    stubCaptures.length = 0;
    const p = sendMessage("255700000904", "TEST recover");
    // flip to ok once attempt 2 has landed, so attempt 3 succeeds
    const until = Date.now() + 15000;
    while (stubCaptures.length < 2 && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 20));
    }
    stubMode = "ok";
    const sent = await p;
    assert(sent === true, `expected true, got ${sent}`);
    assert(stubHits === 3, `expected 3 attempts, got ${stubHits}`);
  });
  await test("sendMessage: 400 (non-429 4xx) => false, no retry (1 attempt)", async () => {
    stubMode = "fail400";
    stubHits = 0;
    const sent = await sendMessage("255700000904", "TEST no-retry");
    assert(sent === false, `expected false, got ${sent}`);
    assert(stubHits === 1, `expected 1 attempt (no 4xx retry), got ${stubHits}`);
  });

  console.log("\n— B3 unit: notifyAdmin routes through retrying helper, DB wins over env —");

  await test("notifyAdmin: sends to configured admin number via /send (no real bot)", async () => {
    const before = await prisma.systemSetting.findUnique({ where: { key: "admin_whatsapp_number" } });
    stubMode = "ok";
    stubHits = 0;
    stubCaptures.length = 0;
    const sent = await notifyAdmin("TEST admin alert (bot-core tests)");
    assert(sent === true, `expected true, got ${sent}`);
    assert(stubHits >= 1, "no /send call captured by stub");
    const cap = stubCaptures[stubCaptures.length - 1];
    assert(/^255\d{9}$/.test(cap.phone ?? ""), "admin phone not a normalized MSISDN (not printed)");
    assert(cap.text === "TEST admin alert (bot-core tests)", "alert text mismatch");
    const after = await prisma.systemSetting.findUnique({ where: { key: "admin_whatsapp_number" } });
    assert(
      before?.value === after?.value && before?.updatedAt?.getTime() === after?.updatedAt?.getTime(),
      "notifyAdmin modified the existing admin_whatsapp_number row (DB must win once set)"
    );
  });
  await test("notifyAdmin: bridge down (503 x3) => honest false (alert not silently dropped)", async () => {
    stubMode = "fail503";
    stubHits = 0;
    // silence the helper's console.error (it logs the destination number) — assert, don't print
    const realConsoleError = console.error;
    console.error = () => {};
    try {
      const sent = await notifyAdmin("TEST admin alert should fail");
      assert(sent === false, `expected false, got ${sent}`);
      assert(stubHits === 3, `expected 3 attempts, got ${stubHits}`);
    } finally {
      console.error = realConsoleError;
    }
  });
  await test("getAdminWhatsappStatus: source=db (live DB row) + placeholder detection", async () => {
    const status = await settings.getAdminWhatsappStatus();
    assert(status.configured === true, `expected configured, got ${JSON.stringify(status)}`);
    assert(status.source === "db", `expected source db (row exists), got ${status.source}`);
    assert(settings.isUsableWhatsappNumber("255XXXX00000") === false, "XXXX placeholder must be unusable");
    assert(settings.isUsableWhatsappNumber("") === false, "empty must be unusable");
    assert(settings.isUsableWhatsappNumber("123") === false, "short number must be unusable");
    assert(settings.isUsableWhatsappNumber("255712345678") === true, "valid MSISDN must be usable");
  });

  console.log("\n— B4 unit: payment flow state machine (in-process handler, stubbed payments API) —");

  let userId = "";
  let userToken = "";
  let checkoutId = "";
  let isIntent = false;
  let orderTotal = 0;

  await test("setup: register TEST user + TEST grocery order via real web API", async () => {
    // Remove leftover rows from earlier partial runs of THIS test suite only
    // (phones are owned by these tests, names are TEST-marked).
    await prisma.user.deleteMany({
      where: {
        phone: { in: [TEST_PHONE, TEST_PHONE_2, TEST_PAYER, "255700000908"] },
        name: { startsWith: "TEST" },
      },
    });
    const reg = await http("POST", `${BASE}/api/auth/register`, BOT_HEADERS, {
      phone: TEST_PHONE,
      name: "TEST Botcore",
    });
    assert(reg.status === 200 || reg.status === 201, `register failed: ${reg.status} ${reg.json.error}`);
    const regData = reg.json.data as { user: { id: string }; token: string };
    userId = regData.user.id;
    userToken = regData.token;
    createdIds.userIds.push(userId);

    const catalog = await botApi.api.getOnDemandCatalog();
    const product = catalog.products.find((p) => p.inStock !== false) ?? catalog.products[0];
    assert(product?.id, "no product in catalog to build a TEST order");
    // Grocery ON_DEMAND orders need the next Wed/Sat delivery slot (48h cutoff).
    const scheduledFor = catalog.deliverySlots?.[0]?.deliveryAt;
    assert(!!scheduledFor, "no delivery slot available in catalog");
    const order = await botApi.api.createOrder({
      userId,
      module: "GROCERY",
      items: [{ productId: product!.id, quantity: 1 }],
      address: "TEST Baraka street",
      note: "TEST order ya bot-core tests",
      scheduledFor,
      paymentTiming: "PAY_NOW",
    });
    checkoutId = order.id;
    orderTotal = Number(order.total);
    isIntent = order.kind === "CHECKOUT_INTENT";
    assert(orderTotal > 0, "order total must be positive");
    if (isIntent) createdIds.intentIds.push(order.id);
    else createdIds.orderIds.push(order.id);
  });

  await test("B4: 'lipa' at MENU resumes stopped payment -> CHOOSING_PAY_PHONE with number choice", async () => {
    session.patchSession(TEST_PHONE, "MENU", {
      locale: "sw",
      userId,
      token: userToken,
      cart: [],
      ...(isIntent
        ? { intentId: checkoutId, orderId: undefined }
        : { orderId: checkoutId, intentId: undefined }),
      payAmount: orderTotal,
    });
    await drive("lipa");
    const st = session.getSession(TEST_PHONE);
    assert(st.state === "CHOOSING_PAY_PHONE", `expected CHOOSING_PAY_PHONE, got ${st.state}`);
    const expected = botMessage("sw", "payChoosePhone", { phone: TEST_PHONE });
    assert(repliesInclude(expected), "payChoosePhone prompt (SW, shows WhatsApp number) not sent");
  });

  await test("B4: persistence — CHOOSING_PAY_PHONE mirrored into web DB BotSession", async () => {
    let row: { state?: string } | undefined;
    for (let i = 0; i < 20; i++) {
      const res = await http("GET", `${BASE}/api/bot/sessions`, BOT_HEADERS);
      const rows = (res.json.data as { phone: string; state: string }[]) ?? [];
      row = rows.find((r) => r.phone === TEST_PHONE);
      if (row?.state === "CHOOSING_PAY_PHONE") break;
      await new Promise((r) => setTimeout(r, 300));
    }
    assert(row?.state === "CHOOSING_PAY_PHONE", `BotSession row not persisted, got ${row?.state ?? "none"}`);
  });

  await test("B4: '2' -> ASK_PAY_PHONE asks for another number", async () => {
    await drive("2");
    assert(session.getSession(TEST_PHONE).state === "ASK_PAY_PHONE", "state not ASK_PAY_PHONE");
    assert(repliesInclude(botMessage("sw", "payAskPhone")), "payAskPhone prompt (SW) not sent");
  });

  await test("B4: invalid phone at ASK_PAY_PHONE re-prompts (payPhoneInvalid)", async () => {
    await drive("hello 12345");
    const st = session.getSession(TEST_PHONE);
    assert(st.state === "ASK_PAY_PHONE", `state changed to ${st.state}, expected re-prompt`);
    assert(repliesInclude(botMessage("sw", "payPhoneInvalid")), "payPhoneInvalid (SW) not sent");
  });

  await test("B4: valid local number normalized and used as payerPhone", async () => {
    const createPaymentCalls: { body: Record<string, unknown>; locale?: string }[] = [];
    const realCreate = botApi.api.createPayment.bind(botApi.api);
    (botApi.api as unknown as Record<string, unknown>).createPayment = async (
      body: Record<string, unknown>,
      locale?: string
    ) => {
      createPaymentCalls.push({ body, locale });
      return {
        kind: isIntent ? ("CHECKOUT_INTENT" as const) : ("ORDER" as const),
        provider: "MANUAL" as const,
        intentId: isIntent ? checkoutId : undefined,
        payment: { id: "TESTPAY-1", amount: String(orderTotal), reference: "MNA-TEST" },
        instructions: {
          lipaNamba: "255700000000",
          name: "MONANA",
          amount: String(orderTotal),
          reference: "MNA-TEST",
          steps: "TEST steps",
        },
        qrDataUrl: "",
      };
    };
    try {
      await drive("0712 345 678");
      const st = session.getSession(TEST_PHONE);
      assert(st.state === "AWAIT_PAYMENT", `expected AWAIT_PAYMENT, got ${st.state}`);
      assert(st.data.payerPhone === "255712345678", `payerPhone not stored: ${st.data.payerPhone}`);
      assert(createPaymentCalls.length === 1, `createPayment called ${createPaymentCalls.length}x`);
      const body = createPaymentCalls[0].body;
      assert(body.phone === "255712345678", `createPayment body.phone wrong: ${String(body.phone)}`);
      if (isIntent) assert(body.intentId === checkoutId, "createPayment intentId mismatch");
      else assert(body.orderId === checkoutId, "createPayment orderId mismatch");
    } finally {
      (botApi.api as unknown as Record<string, unknown>).createPayment = realCreate;
    }
  });

  await test("B4: proof reference at AWAIT_PAYMENT submits and returns to MENU", async () => {
    const submitCalls: Record<string, unknown>[] = [];
    const realSubmit = botApi.api.submitPayment.bind(botApi.api);
    (botApi.api as unknown as Record<string, unknown>).submitPayment = async (body: Record<string, unknown>) => {
      submitCalls.push(body);
      return { orderId: checkoutId };
    };
    try {
      await drive("ABC12345");
      const st = session.getSession(TEST_PHONE);
      assert(st.state === "MENU", `expected MENU, got ${st.state}`);
      assert(submitCalls.length === 1 && submitCalls[0].reference === "ABC12345", "submitPayment reference mismatch");
      const call = submitCalls[0];
      assert(
        call.intentId === checkoutId || call.paymentId === "TESTPAY-1",
        `submitPayment target mismatch: ${JSON.stringify(call)}`
      );
    } finally {
      (botApi.api as unknown as Record<string, unknown>).submitPayment = realSubmit;
    }
  });

  await test("B4: 'menu' during AWAIT_PAYMENT cancels, keeps order, shows main menu", async () => {
    session.patchSession(TEST_PHONE, "AWAIT_PAYMENT", {
      paymentId: "TESTPAY-2",
      paymentProvider: "MANUAL",
      payerPhone: TEST_PAYER,
      payAmount: orderTotal,
      ...(isIntent ? { intentId: checkoutId } : { orderId: checkoutId }),
    });
    await drive("menu");
    const st = session.getSession(TEST_PHONE);
    assert(st.state === "MENU", `expected MENU, got ${st.state}`);
    assert(!st.data.paymentId && !st.data.paymentProvider && !st.data.payerPhone, "payment context not cleared");
    const keptId = isIntent ? st.data.intentId : st.data.orderId;
    assert(keptId === checkoutId, "order/intent was lost on cancel (must keep for 'lipa' resume)");
    assert(st.data.payAmount === orderTotal, "payAmount lost on cancel");
    assert(repliesInclude(botMessage("sw", "paymentCancelled")), "paymentCancelled (SW) not sent");
  });

  await test("B4: 'lipa' after cancel resumes the stopped payment", async () => {
    await drive("lipa");
    assert(session.getSession(TEST_PHONE).state === "CHOOSING_PAY_PHONE", "resume did not reach CHOOSING_PAY_PHONE");
  });

  await test("B4: '0' exits at CHOOSING_PAY_PHONE (exit checked before choice handling)", async () => {
    await drive("0");
    const st = session.getSession(TEST_PHONE);
    assert(st.state === "MENU", `expected MENU after '0', got ${st.state}`);
    assert(repliesInclude(botMessage("sw", "paymentCancelled")), "cancel confirmation missing for '0'");
  });

  await test("B4: 'ghairi' and 'ahsante' exit from ASK_PAYMENT_REFERENCE", async () => {
    for (const kw of ["ghairi", "ahsante"]) {
      session.patchSession(TEST_PHONE, "ASK_PAYMENT_REFERENCE", {
        paymentId: "TESTPAY-3",
        paymentProvider: "MANUAL",
        payAmount: orderTotal,
        orderId: isIntent ? undefined : checkoutId,
        intentId: isIntent ? checkoutId : undefined,
      });
      await drive(kw);
      const st = session.getSession(TEST_PHONE);
      assert(st.state === "MENU", `expected MENU after '${kw}', got ${st.state}`);
      assert(!st.data.paymentId, `paymentId not cleared after '${kw}'`);
    }
  });

  await test("B4: 'menyu' (SW menu keyword) not swallowed during payment", async () => {
    session.patchSession(TEST_PHONE, "AWAIT_PAYMENT", { paymentId: "TESTPAY-4", paymentProvider: "MANUAL" });
    await drive("menyu");
    assert(session.getSession(TEST_PHONE).state === "MENU", "'menyu' did not exit payment flow");
  });

  await test("B4: '1' at CHOOSING_PAY_PHONE pays with the WhatsApp number (default)", async () => {
    // re-park a resumable payment, then resume
    session.patchSession(TEST_PHONE, "MENU", {
      payAmount: orderTotal,
      orderId: isIntent ? undefined : checkoutId,
      intentId: isIntent ? checkoutId : undefined,
    });
    const createPaymentCalls: Record<string, unknown>[] = [];
    const realCreate = botApi.api.createPayment.bind(botApi.api);
    (botApi.api as unknown as Record<string, unknown>).createPayment = async (body: Record<string, unknown>) => {
      createPaymentCalls.push(body);
      return {
        kind: isIntent ? ("CHECKOUT_INTENT" as const) : ("ORDER" as const),
        provider: "MANUAL" as const,
        payment: { id: "TESTPAY-5", amount: String(orderTotal), reference: "MNA-TEST" },
        instructions: {
          lipaNamba: "255700000000",
          name: "MONANA",
          amount: String(orderTotal),
          reference: "MNA-TEST",
          steps: "x",
        },
      };
    };
    try {
      await drive("lipa");
      await drive("1");
      const st = session.getSession(TEST_PHONE);
      assert(st.state === "AWAIT_PAYMENT", `expected AWAIT_PAYMENT, got ${st.state}`);
      assert(createPaymentCalls[0]?.phone === TEST_PHONE, `default payer must be WhatsApp number, got ${String(createPaymentCalls[0]?.phone)}`);
    } finally {
      (botApi.api as unknown as Record<string, unknown>).createPayment = realCreate;
    }
  });

  await test("B4: number typed directly at CHOOSING_PAY_PHONE is used immediately", async () => {
    session.patchSession(TEST_PHONE, "MENU", {
      payAmount: orderTotal,
      orderId: isIntent ? undefined : checkoutId,
      intentId: isIntent ? checkoutId : undefined,
    });
    const createPaymentCalls: Record<string, unknown>[] = [];
    const realCreate = botApi.api.createPayment.bind(botApi.api);
    (botApi.api as unknown as Record<string, unknown>).createPayment = async (body: Record<string, unknown>) => {
      createPaymentCalls.push(body);
      return {
        kind: isIntent ? ("CHECKOUT_INTENT" as const) : ("ORDER" as const),
        provider: "MANUAL" as const,
        payment: { id: "TESTPAY-6", amount: String(orderTotal), reference: "MNA-TEST" },
        instructions: { lipaNamba: "255700000000", name: "MONANA", amount: "1", reference: "MNA-TEST", steps: "x" },
      };
    };
    try {
      await drive("lipa");
      await drive("255765123456");
      const st = session.getSession(TEST_PHONE);
      assert(st.state === "AWAIT_PAYMENT", `expected AWAIT_PAYMENT, got ${st.state}`);
      assert(st.data.payerPhone === "255765123456", `direct number not used: ${st.data.payerPhone}`);
      assert(createPaymentCalls[0]?.phone === "255765123456", "direct number not propagated to createPayment");
    } finally {
      (botApi.api as unknown as Record<string, unknown>).createPayment = realCreate;
    }
  });

  await test("B4: SNIPPE pending -> waiting message; retry keyword after FAILED restarts flow", async () => {
    const statusQueue: ("PENDING" | "FAILED")[] = [];
    const realStatus = botApi.api.getPaymentStatus.bind(botApi.api);
    (botApi.api as unknown as Record<string, unknown>).getPaymentStatus = async () => {
      const status = statusQueue.shift() ?? "PENDING";
      return { status };
    };
    try {
      session.patchSession(TEST_PHONE, "AWAIT_PAYMENT", {
        paymentId: "TESTPAY-7",
        paymentProvider: "SNIPPE",
        payAmount: orderTotal,
        orderId: isIntent ? undefined : checkoutId,
        intentId: isIntent ? checkoutId : undefined,
      });
      statusQueue.push("PENDING");
      await drive("iko wapi?");
      assert(repliesInclude(botMessage("sw", "payPushWaiting")), "payPushWaiting (SW) not sent");

      session.patchSession(TEST_PHONE, "AWAIT_PAYMENT", {
        paymentId: "TESTPAY-7",
        paymentProvider: "SNIPPE",
        payAmount: orderTotal,
      });
      statusQueue.push("FAILED");
      await drive("lipa tena");
      const st = session.getSession(TEST_PHONE);
      assert(st.state === "CHOOSING_PAY_PHONE", `retry after FAILED should restart number choice, got ${st.state}`);
    } finally {
      (botApi.api as unknown as Record<string, unknown>).getPaymentStatus = realStatus;
    }
  });

  await test("B4: SNIPPE PAID clears the payment context and confirms", async () => {
    const realStatus = botApi.api.getPaymentStatus.bind(botApi.api);
    (botApi.api as unknown as Record<string, unknown>).getPaymentStatus = async () => ({ status: "PAID" as const });
    try {
      // re-park an AWAIT_PAYMENT SNIPPE payment (the previous test left CHOOSING_PAY_PHONE)
      session.patchSession(TEST_PHONE, "AWAIT_PAYMENT", {
        paymentId: "TESTPAY-8",
        paymentProvider: "SNIPPE",
        payAmount: orderTotal,
        orderId: isIntent ? undefined : checkoutId,
        intentId: isIntent ? checkoutId : undefined,
      });
      await drive("nimeimaliza");
      const st = session.getSession(TEST_PHONE);
      assert(st.state === "MENU", `expected MENU after PAID, got ${st.state}`);
      assert(!st.data.paymentId && st.data.payAmount === undefined, "payment context not cleared after PAID");
      assert(repliesInclude(botMessage("sw", "paid")), "paid confirmation (SW) not sent");
    } finally {
      (botApi.api as unknown as Record<string, unknown>).getPaymentStatus = realStatus;
    }
  });

  console.log("\n— B1 unit: session persistence + restore hooks —");

  await test("B1: restorePersistedSessions pulls DB rows into the hot Map", async () => {
    const res = await http("POST", `${BASE}/api/bot/sessions`, BOT_HEADERS, {
      phone: TEST_PHONE_2,
      state: "CHOOSING",
      data: { locale: "en", cart: [{ productId: "p1", name: "TEST item", price: 1000, quantity: 2 }] },
    });
    assert(res.json.success === true, `POST /api/bot/sessions failed: ${res.json.error}`);
    const restored = await session.restorePersistedSessions();
    assert(restored >= 1, "restored 0 sessions");
    const st = session.getSession(TEST_PHONE_2);
    assert(st.state === "CHOOSING", `restored state wrong: ${st.state}`);
    assert(st.data.cart?.[0]?.name === "TEST item" && st.data.cart[0].quantity === 2, "restored cart data wrong");
    assert(st.data.locale === "en", "restored locale wrong");
  });

  await test("B1: patchSession/clearSession mirror into web DB BotSession", async () => {
    session.patchSession(TEST_PHONE_2, "AWAIT_PAYMENT", { payAmount: 99 });
    let state = "";
    for (let i = 0; i < 20; i++) {
      const res = await http("GET", `${BASE}/api/bot/sessions`, BOT_HEADERS);
      const rows = (res.json.data as { phone: string; state: string }[]) ?? [];
      state = rows.find((r) => r.phone === TEST_PHONE_2)?.state ?? "";
      if (state === "AWAIT_PAYMENT") break;
      await new Promise((r) => setTimeout(r, 300));
    }
    assert(state === "AWAIT_PAYMENT", `upsert not mirrored (state=${state})`);
    session.clearSession(TEST_PHONE_2);
    let gone = false;
    for (let i = 0; i < 20; i++) {
      const res = await http("GET", `${BASE}/api/bot/sessions`, BOT_HEADERS);
      const rows = (res.json.data as { phone: string }[]) ?? [];
      gone = !rows.some((r) => r.phone === TEST_PHONE_2);
      if (gone) break;
      await new Promise((r) => setTimeout(r, 300));
    }
    assert(gone, "BotSession row not deleted by clearSession");
  });

  console.log("\n— B1 live: /api/bot/sessions bot-channel auth (fails closed) —");

  await test("sessions API: no bot headers -> 403", async () => {
    const res = await http("POST", `${BASE}/api/bot/sessions`, { "Content-Type": "application/json" }, {
      phone: TEST_PHONE_2,
      state: "MENU",
    });
    assert(res.status === 403, `expected 403, got ${res.status}`);
  });
  await test("sessions API: wrong secret -> 403 (header alone cannot impersonate the bot)", async () => {
    const res = await http("POST", `${BASE}/api/bot/sessions`, {
      "Content-Type": "application/json",
      "x-monana-channel": "WHATSAPP",
      "x-monana-bot-secret": "wrong-secret-length-must-differ",
    }, { phone: TEST_PHONE_2, state: "MENU" });
    assert(res.status === 403, `expected 403, got ${res.status}`);
  });
  await test("sessions API: invalid phone -> 400/422", async () => {
    const res = await http("POST", `${BASE}/api/bot/sessions`, BOT_HEADERS, { phone: "abc", state: "MENU" });
    assert(res.status === 400 || res.status === 422, `expected 400/422, got ${res.status}`);
  });

  console.log("\n— B1 live: bot /send + /membership-reminder shared-secret guard —");

  await test("bot /send: no secret -> 401 (message NOT sent)", async () => {
    const res = await http("POST", `${LIVE_BOT}/send`, { "Content-Type": "application/json" }, {
      phone: TEST_PHONE,
      text: "TEST should never send",
    });
    assert(res.status === 401, `expected 401, got ${res.status}`);
    assert(res.json.success === false, "unexpected success");
  });
  await test("bot /send: wrong secret -> 401", async () => {
    const res = await http("POST", `${LIVE_BOT}/send`, {
      "Content-Type": "application/json",
      "x-bot-shared-secret": "definitely-wrong",
    }, { phone: TEST_PHONE, text: "TEST should never send" });
    assert(res.status === 401, `expected 401, got ${res.status}`);
  });
  await test("bot /send: correct secret accepted (fails later at unconnected socket -> 503, nothing sent)", async () => {
    const st = await http("GET", `${LIVE_BOT}/status`);
    const connected = (st.json.data as { connected?: boolean })?.connected === true;
    assert(!connected, "live bot unexpectedly CONNECTED — skipping live accept probe to guarantee no real send");
    for (const headerName of ["x-bot-shared-secret", "x-monana-bot-secret"]) {
      const res = await http("POST", `${LIVE_BOT}/send`, {
        "Content-Type": "application/json",
        [headerName]: SECRET,
      }, { phone: TEST_PHONE, text: "TEST accept probe (socket down, cannot send)" });
      assert(res.status === 503, `expected 503 via ${headerName} (auth passed, socket down), got ${res.status}`);
      assert(String(res.json.error ?? "").length > 0, "expected an error message");
    }
  });
  await test("bot /membership-reminder: correct secret + missing fields -> 400 (guard passed)", async () => {
    const res = await http("POST", `${LIVE_BOT}/membership-reminder`, {
      "Content-Type": "application/json",
      "x-bot-shared-secret": SECRET,
    }, { phone: TEST_PHONE });
    assert(res.status === 400, `expected 400 (validation after auth), got ${res.status}`);
  });

  console.log("\n— B2 live: forgot-password returns 503 when WhatsApp delivery fails —");

  await test("forgot-password: unknown phone -> ok without delivery (no enumeration)", async () => {
    const res = await http("POST", `${BASE}/api/auth/forgot-password`, { "Content-Type": "application/json" }, {
      phone: TEST_PHONE_2, // no user registered with this number
    });
    assert(res.status === 200, `expected 200, got ${res.status}`);
    const data = res.json.data as { ok?: boolean };
    assert(data?.ok === true, "expected ok:true for unknown phone");
  });
  await test("forgot-password: existing TEST user + bot disconnected -> 503 bilingual error (NOT success)", async () => {
    const st = await http("GET", `${LIVE_BOT}/status`);
    const connected = (st.json.data as { connected?: boolean })?.connected === true;
    assert(!connected, "live bot connected — skipping live 503 probe (would attempt a real send)");
    const res = await http("POST", `${BASE}/api/auth/forgot-password`, { "Content-Type": "application/json" }, {
      phone: TEST_PHONE,
    });
    assert(res.status === 503, `expected 503 when delivery fails, got ${res.status}`);
    assert(res.json.success === false, "success must be false when delivery fails");
    const err = String(res.json.error ?? "");
    assert(err.includes("Tafadhali jaribu tena") && err.includes("temporarily unavailable"), `not the bilingual message: ${err.slice(0, 80)}`);
  });

  console.log("\n— B3 live: admin settings surface the missing-number warning —");

  let adminToken = "";
  const TEST_ADMIN_PHONE = "255700000908";
  createdIds.adminPhones = [TEST_ADMIN_PHONE];
  await test("setup+admin login: create TEST admin (removed afterwards), login via API", async () => {
    // No pre-existing admin password is known (SQL files hold hashes only), so
    // create a clearly-TEST admin row, login through the API, delete it at cleanup.
    const bcrypt = (await import("bcryptjs")).default;
    const testPwd = `TEST-${Math.random().toString(36).slice(2)}-botcore`;
    await prisma.user.upsert({
      where: { phone: TEST_ADMIN_PHONE },
      create: {
        phone: TEST_ADMIN_PHONE,
        name: "TEST Admin Botcore",
        role: "ADMIN",
        locale: "sw",
        password: await bcrypt.hash(testPwd, 10),
      },
      update: { role: "ADMIN", password: await bcrypt.hash(testPwd, 10) },
    });
    const res = await http("POST", `${BASE}/api/auth/login`, { "Content-Type": "application/json" }, {
      phone: TEST_ADMIN_PHONE,
      password: testPwd,
    });
    assert(res.json.success && typeof res.json.data === "object", `admin login failed: ${res.json.error}`);
    adminToken = ((res.json.data as { token: string }) ?? {}).token;
    assert(!!adminToken, "no admin token");
  });
  await test("GET /api/admin/settings exposes warnings.adminWhatsappMissing + source", async () => {
    const res = await http("GET", `${BASE}/api/admin/settings`, { Authorization: `Bearer ${adminToken}` });
    assert(res.json.success === true, `settings fetch failed: ${res.json.error}`);
    const warnings = (res.json.data as { warnings?: { adminWhatsappMissing?: boolean; adminWhatsappSource?: string } })
      ?.warnings;
    assert(!!warnings, "no warnings object in /api/admin/settings payload");
    assert(typeof warnings!.adminWhatsappMissing === "boolean", "adminWhatsappMissing not boolean");
    assert(["db", "env", "none"].includes(warnings!.adminWhatsappSource ?? ""), `bad source: ${warnings!.adminWhatsappSource}`);
    assert(warnings!.adminWhatsappMissing === (warnings!.adminWhatsappSource === "none"), "missing flag inconsistent with source");
    console.log(`    (live: adminWhatsappMissing=${warnings!.adminWhatsappMissing}, source=${warnings!.adminWhatsappSource})`);
  });

  console.log("\n— B4 live: real payments API accepts the arbitrary payer phone (MANUAL, no Snippe key) —");

  await test("POST /api/payments (bot channel) accepts { intentId, phone } with alternate payer number", async () => {
    // PAY_NOW creates a CheckoutIntent (same shape the bot uses: isIntent=true).
    const res = await http("POST", `${BASE}/api/payments`, BOT_HEADERS, {
      intentId: checkoutId,
      phone: TEST_PAYER,
    });
    assert(res.status === 200 || res.status === 201, `createPayment failed: ${res.status} ${res.json.error}`);
    const pay = res.json.data as { provider?: string; intentId?: string };
    assert(pay.provider === "MANUAL", `expected MANUAL provider (no Snippe key locally), got ${pay.provider}`);
    assert(pay.intentId === checkoutId, "intentId mismatch in response");
  });

  console.log("\n— cleanup —");
  session.clearSession(TEST_PHONE);
  session.clearSession(TEST_PHONE_2);
  // wait for the persisted deletes to land, then confirm rows are gone
  let cleaned = false;
  for (let i = 0; i < 20; i++) {
    const res = await http("GET", `${BASE}/api/bot/sessions`, BOT_HEADERS);
    const rows = (res.json.data as { phone: string }[]) ?? [];
    cleaned = !rows.some((r) => r.phone === TEST_PHONE || r.phone === TEST_PHONE_2);
    if (cleaned) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  if (cleaned) passed += 1;
  else bad("BotSession rows for TEST phones deleted", new Error("rows still present after clearSession"));

  // Remove every TEST record this run created (only rows this script made).
  await test("cleanup: TEST intents, reset tokens, payments, orders, users, admin", async () => {
    for (const uid of createdIds.userIds) {
      await prisma.checkoutIntent.deleteMany({ where: { userId: uid } });
      await prisma.passwordResetToken.deleteMany({ where: { userId: uid } });
      const orders = await prisma.order.findMany({ where: { userId: uid }, select: { id: true } });
      for (const o of orders) await prisma.payment.deleteMany({ where: { orderId: o.id } });
      await prisma.order.deleteMany({ where: { userId: uid } });
      await prisma.grocerySubscription.deleteMany({ where: { userId: uid } });
      await prisma.wallet.deleteMany({ where: { userId: uid } });
      await prisma.user.delete({ where: { id: uid } });
    }
    for (const phone of createdIds.adminPhones ?? []) {
      await prisma.user.deleteMany({ where: { phone, name: "TEST Admin Botcore" } });
    }
    const leftovers = await prisma.user.count({
      where: { OR: [{ phone: { startsWith: "25570000090" } }, { name: { startsWith: "TEST Botcore" } }] },
    });
    assert(leftovers === 0, `${leftovers} TEST rows left behind`);
  });

  writeIds();
  console.log(`\nTest ids written to ${IDS_FILE} for targeted psql cleanup`);
  console.log(`\n==== RESULTS: ${passed} passed, ${failed} failed ====`);
  if (failures.length) {
    console.log("\nFailures:");
    for (const f of failures) console.log(`  - ${f}`);
  }
  await new Promise((resolve) => stubServer.close(resolve));
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("fatal:", err);
  process.exit(2);
});
