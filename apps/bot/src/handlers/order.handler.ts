import type { IncomingMessage } from "../connection/whatsapp";
import { botMessage } from "@monana/i18n";
import {
  BOT_KEYWORDS,
  isPaidWithoutReference,
  matchPauseWeeks,
  matchesKeyword,
} from "@monana/i18n";
import { normalizeTanzaniaPhone, parseCustomerPaymentReference } from "@monana/utils";
import {
  moduleLabel,
  formatPricePerUnit,
  formatQuantity,
  dayOfWeekLabel,
  frequencyLabel,
  localeDateString,
  localeDateTimeString,
  countDistinctBasketProducts,
  MIN_GROCERY_MEMBERSHIP_DISTINCT_PRODUCTS,
} from "@monana/utils";
import { getSession, patchSession, clearSession, sessionLocale, type AppLocale } from "../services/session.service";
import { api } from "../services/api.service";
import { handleAuthFlow, handleWelcomeAuth, isAuthKeyword, msg, showWelcome } from "./auth.handler";
import {
  showGroceryHub,
  handleGroceryHub,
  handleSubscribeChoice,
  handlePackageChoice,
  handlePackageDay,
  handlePackageAddress,
  handleManageSubscription,
  renderWeeklyDeliverySlotsForOnDemand,
} from "./grocery.handler";
import {
  showRestaurantHub,
  handleRestaurantHub,
  handleRestaurantMembershipSlots,
  handleRestaurantMembershipAddress,
  handleRestaurantMembershipManage,
  formatAllWindowsClosedMessage,
  formatSlotClosedMessage,
  formatSlotPickerLines,
} from "./restaurant.handler";
import {
  sendPaymentRequest,
  startPaymentWithPayerPhone,
  finishPaymentProof,
} from "./payment.handler";
import { formatTZS, numberedList } from "../utils/formatter";

type Reply = (text: string) => Promise<void>;

const PAYMENT_FLOW_STATES = new Set([
  "CHOOSING_PAY_PHONE",
  "ASK_PAY_PHONE",
  "AWAIT_PAYMENT",
  "ASK_PAYMENT_REFERENCE",
]);

/** Customer can resume a stopped payment with these keywords at the main menu. */
const RESUME_PAYMENT_KEYWORDS = ["lipa", "pay", "lipa tena", "pay now", "lipa sasa"];

/** Keywords that stop the payment flow and return to the main menu. */
const PAYMENT_EXIT_KEYWORDS = [
  "0",
  "cancel",
  "ghairi",
  "futa",
  "stop",
  "simama",
  "toka",
  "exit",
  "ahsante",
  "asante",
  "hapana",
];

function isPaymentExitKeyword(lower: string): boolean {
  if (PAYMENT_EXIT_KEYWORDS.includes(lower)) return true;
  return (
    matchesKeyword(lower, BOT_KEYWORDS.menu) ||
    matchesKeyword(lower, BOT_KEYWORDS.home)
  );
}

export async function handleMessage(incoming: IncomingMessage, reply: Reply): Promise<void> {
  const { phone, text } = incoming;
  const lower = text.toLowerCase().trim();
  const session = getSession(phone);
  const locale = sessionLocale(phone);

  if (PAYMENT_FLOW_STATES.has(session.state)) {
    return handlePaymentFlowMessage(phone, text, reply);
  }

  if (isAuthKeyword(lower) || session.state === "REGISTER_NAME") {
    const handled = await handleAuthFlow(phone, text, reply);
    if (handled) return;
  }

  if (
    matchesKeyword(lower, BOT_KEYWORDS.greetings) ||
    matchesKeyword(lower, BOT_KEYWORDS.menu) ||
    matchesKeyword(lower, BOT_KEYWORDS.home)
  ) {
    return handleWelcomeAuth(phone, reply);
  }

  if (!session.data.userId) {
    return handleWelcomeAuth(phone, reply);
  }

  if (matchesKeyword(lower, BOT_KEYWORDS.language)) {
    patchSession(phone, "CHOOSING_LANGUAGE");
    return reply(msg(phone, "languagePrompt"));
  }

  const pauseWeeks = matchPauseWeeks(lower);
  if (pauseWeeks != null) {
    return handlePauseSubscription(phone, pauseWeeks, reply);
  }

  if (matchesKeyword(lower, BOT_KEYWORDS.edit)) {
    return handleEditBasketStart(phone, reply);
  }

  // B4: a stopped payment can be resumed from the main menu ("lipa").
  if (
    session.state === "MENU" &&
    session.data.payAmount != null &&
    (session.data.intentId || session.data.orderId) &&
    matchesKeyword(lower, RESUME_PAYMENT_KEYWORDS)
  ) {
    const isIntent = !session.data.orderId && !!session.data.intentId;
    return sendPaymentRequest(
      phone,
      (session.data.intentId ?? session.data.orderId)!,
      session.data.payAmount,
      reply,
      undefined,
      { isIntent }
    );
  }

  switch (session.state) {
    case "MENU":
      return handleMenu(phone, lower, reply);
    case "CHOOSING_LANGUAGE":
      return handleLanguageChoice(phone, lower, reply);
    case "CHOOSING_SLOT":
      return handleSlotChoice(phone, lower, reply);
    case "CHOOSING":
      return handleChoosing(phone, lower, reply);
    case "CHOOSING_MEMBERSHIP_PLAN":
      return handleMembershipPlan(phone, lower, reply);
    case "CHOOSING_MEMBERSHIP_DAY":
      return handleMembershipDay(phone, lower, reply);
    case "ASK_GROCERY_DELIVERY":
      return handleGroceryDelivery(phone, lower, reply);
    case "ASK_ADDRESS":
      return handleAddress(phone, text, reply);
    case "ASK_EXTRA_DETAILS":
      return handleExtraDetails(phone, text, reply);
    case "ASK_PAYMENT_TIMING":
      return handlePaymentTiming(phone, lower, reply);
    case "ASK_SUB_ADDRESS":
      return handleSubAddress(phone, text, reply);
    case "CHOOSING_RESTAURANT_HUB":
      return handleRestaurantHub(phone, lower, reply);
    case "ASK_SPECIAL_ORDER_DISH":
      return handleSpecialOrderDish(phone, text, reply);
    case "ASK_SPECIAL_ORDER_REQUIREMENTS":
      return handleSpecialOrderRequirements(phone, text, reply);
    case "ASK_SPECIAL_ORDER_TIME":
      return handleSpecialOrderTime(phone, text, reply);
    case "ASK_SPECIAL_ORDER_ADDRESS":
      return handleSpecialOrderAddress(phone, text, reply);
    case "CHOOSING_RESTAURANT_MEMBERSHIP_SLOTS":
      return handleRestaurantMembershipSlots(phone, text, reply);
    case "ASK_RESTAURANT_MEMBERSHIP_ADDRESS":
      return handleRestaurantMembershipAddress(phone, text, reply);
    case "MANAGING_RESTAURANT_MEMBERSHIP":
      return handleRestaurantMembershipManage(phone, lower, reply);
    case "CHOOSING_GROCERY":
      return handleGroceryHub(phone, lower, reply);
    case "MANAGING_SUBSCRIPTION":
      return handleManageSubscription(phone, lower, reply);
    case "CHOOSING_SUBSCRIBE":
      return handleSubscribeChoice(phone, lower, reply);
    case "CHOOSING_PACKAGE":
      return handlePackageChoice(phone, lower, reply);
    case "CHOOSING_PACKAGE_DAY":
      return handlePackageDay(phone, lower, reply);
    case "ASK_PACKAGE_ADDRESS":
      return handlePackageAddress(phone, text, reply);
    default:
      return reply(`${msg(phone, "fallback")}\n\n${msg(phone, "pauseHint")}`);
  }
}

/** Append a short, friendly "type 0 to go back" line to any choice prompt. */
function withBack(phone: string, body: string): string {
  return `${body}\n\n${msg(phone, "backHint")}`;
}

/**
 * Router for everything while a payment is in progress.
 * Exit keywords are checked FIRST so the customer can always stop and go back
 * to the main menu; the order/intent is kept so "lipa" can resume later.
 */
async function handlePaymentFlowMessage(phone: string, text: string, reply: Reply) {
  const session = getSession(phone);
  const lower = text.toLowerCase().trim();

  if (isPaymentExitKeyword(lower)) {
    return cancelPaymentFlow(phone, reply);
  }

  // B4: which number should pay?
  if (session.state === "CHOOSING_PAY_PHONE") {
    return handlePayPhoneChoice(phone, text, reply);
  }
  if (session.state === "ASK_PAY_PHONE") {
    return handlePayPhoneEntry(phone, text, reply);
  }

  if (!session.data.paymentId && !session.data.intentId) {
    patchSession(phone, "MENU", {
      locale: session.data.locale,
      userId: session.data.userId,
      userName: session.data.userName,
      token: session.data.token,
      botMenu: session.data.botMenu,
      cart: [],
    });
    return reply(msg(phone, "fallback"));
  }

  // Snippe: the USSD push is approved on the phone — no reference to type.
  if (session.data.paymentProvider === "SNIPPE") {
    return handleSnippePaymentStatus(phone, text, reply);
  }

  const ref = parseCustomerPaymentReference(text);
  if (ref) {
    return handlePaymentProof(phone, ref, reply);
  }

  if (session.state === "AWAIT_PAYMENT" && isPaidWithoutReference(text)) {
    patchSession(phone, "ASK_PAYMENT_REFERENCE", session.data);
    return reply(msg(phone, "paymentReferencePrompt"));
  }

  return reply(
    msg(phone, session.state === "ASK_PAYMENT_REFERENCE" ? "paymentReferenceInvalid" : "awaitingPayment")
  );
}

/** Stop the payment flow, keep the order/intent for a later "lipa", show the menu. */
async function cancelPaymentFlow(phone: string, reply: Reply) {
  const session = getSession(phone);
  const locale = sessionLocale(phone);
  const hadPayment = !!(session.data.orderId || session.data.intentId || session.data.paymentId);

  patchSession(phone, "MENU", {
    ...session.data,
    paymentId: undefined,
    paymentProvider: undefined,
    payerPhone: undefined,
    payHeading: undefined,
  });
  // orderId / intentId / payAmount stay on the session so "lipa" can resume.

  if (hadPayment) {
    await reply(botMessage(locale, "paymentCancelled"));
  } else {
    await reply(msg(phone, "backHome"));
  }
  return showWelcome(phone, reply);
}

/** Parse a Tanzanian payer number from free text ("0712...", "255712...", with spaces). */
function parsePayerPhone(text: string): string | null {
  const digits = normalizeTanzaniaPhone(text);
  return /^255[67]\d{8}$/.test(digits) ? digits : null;
}

/** CHOOSING_PAY_PHONE: "1" = this number, "2" = another, or send a number directly. */
async function handlePayPhoneChoice(phone: string, text: string, reply: Reply) {
  const session = getSession(phone);
  const locale = sessionLocale(phone);
  const lower = text.toLowerCase().trim();

  if (lower === "2") {
    patchSession(phone, "ASK_PAY_PHONE", session.data);
    return reply(botMessage(locale, "payAskPhone"));
  }

  const payer = parsePayerPhone(text);
  if (payer) {
    return startPaymentWithPayerPhone(phone, payer, reply);
  }

  // Explicit "1" only — a stray word (e.g. "sawa") must never silently fire a
  // USSD push to the customer's own number; re-ask instead.
  if (lower === "1") {
    return startPaymentWithPayerPhone(phone, phone, reply);
  }
  return reply(botMessage(locale, "payChoosePhone", { phone }));
}

/** ASK_PAY_PHONE: expecting a Tanzanian phone number. */
async function handlePayPhoneEntry(phone: string, text: string, reply: Reply) {
  const locale = sessionLocale(phone);
  const payer = parsePayerPhone(text);
  if (!payer) {
    return reply(botMessage(locale, "payPhoneInvalid"));
  }
  return startPaymentWithPayerPhone(phone, payer, reply);
}

/** Snippe flow: check the payment status on every message from the customer. */
async function handleSnippePaymentStatus(phone: string, text: string, reply: Reply) {
  const session = getSession(phone);
  const locale = sessionLocale(phone);
  const lower = text.toLowerCase().trim();
  const wantsRetry = /^(lipa|pay|tena|retry|jaribu|lipa tena)$/.test(lower);

  let status: "PENDING" | "PAID" | "FAILED" = "PENDING";
  try {
    const res = await api.getPaymentStatus(
      session.data.intentId
        ? { intentId: session.data.intentId }
        : { paymentId: session.data.paymentId }
    );
    status = res.status;
  } catch {
    // network/API hiccup — treat as still pending
  }

  if (status === "PAID") {
    const keep = {
      locale: session.data.locale,
      userId: session.data.userId,
      userName: session.data.userName,
      token: session.data.token,
      botMenu: session.data.botMenu,
    };
    patchSession(phone, "MENU", {
      ...keep,
      cart: [],
      orderId: undefined,
      intentId: undefined,
      paymentId: undefined,
      paymentProvider: undefined,
      payAmount: undefined,
      payerPhone: undefined,
      payHeading: undefined,
      membershipMode: false,
      activeSubscriptionId: undefined,
      groceryPackages: undefined,
      selectedPackageId: undefined,
    });
    return reply(botMessage(locale, "paid"));
  }

  if (status === "FAILED") {
    if (wantsRetry) {
      const checkoutId = session.data.intentId ?? session.data.orderId;
      if (checkoutId && session.data.payAmount != null) {
        return sendPaymentRequest(
          phone,
          checkoutId,
          session.data.payAmount,
          reply,
          undefined,
          { isIntent: !!session.data.intentId }
        );
      }
    }
    return reply(botMessage(locale, "payPushFailed"));
  }

  return reply(botMessage(locale, "payPushWaiting"));
}

async function handleLanguageChoice(phone: string, choice: string, reply: Reply) {
  const session = getSession(phone);
  const nextLocale: AppLocale | null =
    choice === "1" ? "en" : choice === "2" ? "sw" : null;
  if (!nextLocale) return reply(msg(phone, "languagePrompt"));

  if (session.data.userId) {
    await api.updateLocale(session.data.userId, nextLocale);
  }
  const menu = await api.getBotMenu(nextLocale);
  patchSession(phone, "MENU", {
    locale: nextLocale,
    botMenu: { welcome: menu.welcome, actionByKey: menu.actionByKey, messages: menu.messages },
  });
  const label = nextLocale === "sw" ? "Kiswahili" : "English";
  await reply(`${botMessage(nextLocale, "languageChanged", { language: label })}\n\n${menu.welcome}`);
}

async function handlePauseSubscription(phone: string, weeks: number, reply: Reply) {
  const locale = sessionLocale(phone);
  const { userId } = getSession(phone).data;
  if (!userId) return reply(msg(phone, "fallback"));
  const subs = await api.listUserSubscriptions(userId);
  const active = subs.find((s) => s.status === "ACTIVE" || s.status === "PENDING_PAYMENT");
  if (!active) return reply(botMessage(locale, "noActiveSubscription"));
  await api.pauseSubscription(active.id, weeks);
  return reply(botMessage(locale, "subscriptionPaused", { weeks }));
}

async function handleEditBasketStart(phone: string, reply: Reply) {
  const session = getSession(phone);
  const locale = sessionLocale(phone);
  const { userId } = session.data;
  if (!userId) return reply(msg(phone, "fallback"));
  const subs = await api.listUserSubscriptions(userId);
  const active = subs.find((s) => s.status === "ACTIVE" || s.status === "PENDING_PAYMENT");
  if (!active) return reply(botMessage(locale, "noSubscriptions"));
  const upcoming = await api.getSubscriptionUpcoming(active.id);
  if (!upcoming.canEditBasket) {
    return reply(
      botMessage(locale, "cannotEditBasket", {
        cutoff: upcoming.cutoffAt ? localeDateTimeString(upcoming.cutoffAt, locale) : "—",
      })
    );
  }
  const catalog = await api.getOnDemandCatalog();
  patchSession(phone, "CHOOSING", {
    module: "GROCERY",
    groceryProducts: catalog.products,
    cart: [],
    activeSubscriptionId: active.id,
    membershipMode: false,
  });
  return reply(
    `${botMessage(locale, "editBasketHeader", {
      date: upcoming.nextRunAt ? localeDateString(upcoming.nextRunAt, locale) : "—",
    })}\n${renderProductList(catalog.products, locale, msg(phone, "groceryOnDemandHeader"))}\n\n${msg(phone, "askMoreOrDone")}`
  );
}

async function handleMenu(phone: string, choice: string, reply: Reply) {
  const session = getSession(phone);
  const locale = sessionLocale(phone);
  const action = session.data.botMenu?.actionByKey[choice];

  if (!action) {
    if (!session.data.botMenu) {
      await showWelcome(phone, reply, session.data.userName);
      return;
    }
    return reply(msg(phone, "chooseAgain"));
  }

  switch (action) {
    case "RESTAURANT":
      return showRestaurantHub(phone, reply);
    case "GROCERY":
      return showGroceryHub(phone, reply);
    case "GROCERY_ON_DEMAND":
    case "GROCERY_MEMBERSHIP":
      return showGroceryHub(phone, reply);
    case "MY_ORDERS":
      return handleMyOrders(phone, reply);
    case "HELP":
      return reply(msg(phone, "support"));
    case "LANGUAGE":
      patchSession(phone, "CHOOSING_LANGUAGE");
      return reply(msg(phone, "languagePrompt"));
    default:
      return reply(msg(phone, "chooseAgain"));
  }
}

async function handleMyOrders(phone: string, reply: Reply) {
  const locale = sessionLocale(phone);
  const { userId } = getSession(phone).data;
  if (!userId) return reply(msg(phone, "chooseAgain"));
  const [orders, subs] = await Promise.all([
    api.getUserOrders(userId),
    api.listUserSubscriptions(userId).catch(() => [] as Awaited<ReturnType<typeof api.listUserSubscriptions>>),
  ]);
  const lines: string[] = [];
  if (orders.length) {
    lines.push(locale === "sw" ? "🧾 *Oda:*" : "🧾 *Orders:*");
    lines.push(
      ...orders.slice(0, 4).map(
        (o) => `#${o.id.slice(-6)} • ${orderTypeLabel(o, locale)} • ${o.status} • ${formatTZS(Number(o.total))}`
      )
    );
  }
  if (subs.length) {
    lines.push("", msg(phone, "mySubscriptions").trim());
    lines.push(
      ...subs.slice(0, 3).map(
        (s) =>
          `• ${s.package.name} (${frequencyLabel(s.frequency, locale)}) — ${s.status}` +
          (s.nextRunAt ? `\n  ${locale === "sw" ? "Utoaji" : "Delivery"}: ${localeDateString(s.nextRunAt, locale)}` : "")
      )
    );
  }
  if (!lines.length) return reply(botMessage(locale, "noOrdersYet"));
  return reply(lines.join("\n"));
}

function orderTypeLabel(o: { module: string; orderType?: string | null }, locale: AppLocale) {
  if (o.module === "GROCERY" && o.orderType === "SUBSCRIPTION") {
    return botMessage(locale, "orderSubscription");
  }
  if (o.module === "GROCERY") return botMessage(locale, "orderOnDemand");
  return moduleLabel(o.module as "RESTAURANT" | "GROCERY", locale).title;
}

async function handleSlotChoice(phone: string, choice: string, reply: Reply) {
  const locale = sessionLocale(phone);
  const payload = await api.listSlots(locale);
  const { slots } = payload;

  if (payload.allClosed) {
    patchSession(phone, "CHOOSING_RESTAURANT_HUB", { module: "RESTAURANT", cart: [] });
    return reply(withBack(phone, formatAllWindowsClosedMessage(locale, payload)));
  }

  const index = Number(choice) - 1;
  const slotEntry = slots[index];
  if (!slotEntry) {
    return reply(
      withBack(
        phone,
        botMessage(locale, "restaurantChooseSlot", {
          slots: formatSlotPickerLines(slots, locale),
        })
      )
    );
  }
  if (slotEntry.status === "CLOSED") {
    return reply(withBack(phone, formatSlotClosedMessage(locale, slotEntry)));
  }
  const slot = slotEntry.slot as "BREAKFAST" | "LUNCH" | "DINNER";
  const items = await api.listRestaurantMenu(slot);
  if (!items.length) return reply(msg(phone, "emptyCatalog"));
  patchSession(phone, "CHOOSING", { mealSlot: slot, menuItems: items, cart: [], membershipMode: false });
  return reply(renderProductList(items, locale, `${moduleLabel("RESTAURANT", locale).emoji} ${moduleLabel("RESTAURANT", locale).title} — ${slotEntry.label}`));
}

function parseSpecialOrderRequestedFor(raw: string): string | null {
  const normalized = raw.trim().replace("T", " ");
  const match = normalized.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2})$/);
  if (!match) return null;

  const [, y, m, d, h, min] = match;
  const hour = Number(h);
  const minute = Number(min);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;

  const iso = `${y}-${m}-${d}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00+03:00`;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

async function handleSpecialOrderDish(phone: string, text: string, reply: Reply) {
  const locale = sessionLocale(phone);
  const dishName = text.trim();
  if (dishName.length < 2) {
    return reply(withBack(phone, botMessage(locale, "restaurantSpecialOrderAskDish")));
  }
  patchSession(phone, "ASK_SPECIAL_ORDER_REQUIREMENTS", { specialOrderDishName: dishName });
  return reply(withBack(phone, botMessage(locale, "restaurantSpecialOrderAskRequirements")));
}

async function handleSpecialOrderRequirements(phone: string, text: string, reply: Reply) {
  const locale = sessionLocale(phone);
  const trimmed = text.trim();
  const specialOrderRequirements =
    trimmed === "-" || trimmed.toLowerCase() === "skip" || trimmed.toLowerCase() === "ruka"
      ? undefined
      : trimmed;
  patchSession(phone, "ASK_SPECIAL_ORDER_TIME", { specialOrderRequirements });
  return reply(withBack(phone, botMessage(locale, "restaurantSpecialOrderAskTime")));
}

async function handleSpecialOrderTime(phone: string, text: string, reply: Reply) {
  const locale = sessionLocale(phone);
  const requestedFor = parseSpecialOrderRequestedFor(text);
  if (!requestedFor) {
    return reply(withBack(phone, botMessage(locale, "restaurantSpecialOrderTimeInvalid")));
  }
  patchSession(phone, "ASK_SPECIAL_ORDER_ADDRESS", { specialOrderRequestedFor: requestedFor });
  return reply(withBack(phone, botMessage(locale, "restaurantSpecialOrderAskAddress")));
}

async function handleSpecialOrderAddress(phone: string, text: string, reply: Reply) {
  const session = getSession(phone);
  const locale = sessionLocale(phone);
  const { userId, specialOrderDishName, specialOrderRequestedFor, specialOrderRequirements } = session.data;
  if (!userId || !specialOrderDishName || !specialOrderRequestedFor) {
    patchSession(phone, "CHOOSING_RESTAURANT_HUB", {
      module: "RESTAURANT",
      cart: [],
      specialOrderDishName: undefined,
      specialOrderRequirements: undefined,
      specialOrderRequestedFor: undefined,
    });
    return reply(withBack(phone, botMessage(locale, "restaurantHubTitle")));
  }

  const trimmed = text.trim();
  const address =
    trimmed === "-" || trimmed.toLowerCase() === "skip" || trimmed.toLowerCase() === "ruka"
      ? undefined
      : trimmed;

  try {
    await api.createSpecialOrder({
      userId,
      dishName: specialOrderDishName,
      specialRequirements: specialOrderRequirements,
      requestedFor: specialOrderRequestedFor,
      address,
    });
    patchSession(phone, "CHOOSING_RESTAURANT_HUB", {
      module: "RESTAURANT",
      cart: [],
      specialOrderDishName: undefined,
      specialOrderRequirements: undefined,
      specialOrderRequestedFor: undefined,
    });
    return reply(withBack(phone, botMessage(locale, "restaurantSpecialOrderCreated")));
  } catch (err) {
    const errText = err instanceof Error ? err.message : botMessage(locale, "restaurantSpecialOrderFailed");
    patchSession(phone, "ASK_SPECIAL_ORDER_TIME");
    return reply(withBack(phone, `❌ ${errText}\n\n${botMessage(locale, "restaurantSpecialOrderAskTime")}`));
  }
}

async function handleMembershipPlan(phone: string, choice: string, reply: Reply) {
  const plan = choice === "1" ? "WEEKLY" : choice === "2" ? "MONTHLY" : null;
  if (!plan) return reply(msg(phone, "membershipChoosePlan"));
  const locale = sessionLocale(phone);
  const setup = await api.getMembershipSetup(locale);
  patchSession(phone, "CHOOSING_MEMBERSHIP_DAY", {
    membershipPlan: plan,
    deliverySlots: plan === "WEEKLY" ? setup.deliveryDays?.weekly ?? [] : undefined,
  });
  return reply(
    withBack(
      phone,
      plan === "WEEKLY"
        ? renderWeeklyDeliverySlotsForOnDemand(phone, setup.deliveryDays?.weekly ?? [], locale)
        : msg(phone, "membershipChooseDayRecurring")
    )
  );
}

async function handleMembershipDay(phone: string, input: string, reply: Reply) {
  const session = getSession(phone);
  const locale = sessionLocale(phone);
  const plan = session.data.membershipPlan;
  if (!plan) return reply(msg(phone, "fallback"));

  let preferredDayOfWeek: number | undefined;
  let scheduledDeliveryDate: string | undefined;

  if (plan === "WEEKLY") {
    const slots = session.data.deliverySlots ?? [];
    const slot = slots[Number(input) - 1];
    if (!slot) {
      return reply(
        withBack(phone, renderWeeklyDeliverySlotsForOnDemand(phone, slots, locale))
      );
    }
    preferredDayOfWeek = slot.dayOfWeek;
    scheduledDeliveryDate = slot.date;
  } else {
    const dayMap: Record<string, number> = { "1": 3, "2": 6 };
    const dow = dayMap[input];
    if (dow == null) return reply(withBack(phone, msg(phone, "membershipChooseDayRecurring")));
    preferredDayOfWeek = dow;
  }

  const setup = await api.getMembershipSetup(locale);
  patchSession(phone, "CHOOSING", {
    module: "GROCERY",
    groceryProducts: setup.products,
    cart: [],
    membershipMode: true,
    preferredDayOfWeek,
    scheduledDeliveryDate,
  });
  const schedule =
    locale === "sw"
      ? `Kila ${dayOfWeekLabel(preferredDayOfWeek!, "sw")}`
      : `Every ${dayOfWeekLabel(preferredDayOfWeek!, "en")}`;
  return reply(
    `✅ ${locale === "sw" ? "Utoaji" : "Delivery"}: *${schedule}*\n\n${msg(phone, "membershipBasketHint")}\n${renderProductList(setup.products, locale)}`
  );
}

async function handleChoosing(phone: string, input: string, reply: Reply) {
  const session = getSession(phone);
  const locale = sessionLocale(phone);
  const list = session.data.module === "GROCERY" ? session.data.groceryProducts : session.data.menuItems;
  if (!list?.length) return reply(msg(phone, "fallback"));

  if (matchesKeyword(input, BOT_KEYWORDS.done)) {
    if (!session.data.cart.length) return reply(msg(phone, "cartEmptyHint"));
    if (session.data.activeSubscriptionId) {
      return handleEditBasketFinish(phone, reply);
    }
    if (session.data.membershipMode && session.data.module === "GROCERY") {
      const distinct = countDistinctBasketProducts(
        session.data.cart
          .filter((c) => c.productId)
          .map((c) => ({ productId: c.productId!, quantity: c.quantity }))
      );
      if (distinct < MIN_GROCERY_MEMBERSHIP_DISTINCT_PRODUCTS) {
        return reply(
          withBack(
            phone,
            botMessage(locale, "membershipBasketTooSmall", { n: String(distinct) }) +
              `\n\n${msg(phone, "askMoreOrDone")}`
          )
        );
      }
    }
    if (session.data.module === "GROCERY" && !session.data.membershipMode) {
      const catalog = await api.getOnDemandCatalog();
      patchSession(phone, "ASK_GROCERY_DELIVERY", {
        deliverySlots: catalog.deliverySlots ?? [],
      });
      return reply(
        `${cartSummary(session.data.cart, locale)}\n\n${renderWeeklyDeliverySlotsForOnDemand(phone, catalog.deliverySlots ?? [], locale)}`
      );
    }
    patchSession(phone, session.data.membershipMode ? "ASK_SUB_ADDRESS" : "ASK_ADDRESS");
    return reply(`${cartSummary(session.data.cart, locale)}\n\n${msg(phone, "addressHint")}`);
  }

  const match = input.match(/^(\d+)(?:\s*x?\s*(\d+(?:\.\d+)?))?$/);
  // Not a number → treat as a product-name search (or "*zote*" to show all).
  if (!match) return handleProductSearch(phone, input, reply);

  const index = Number(match[1]) - 1;
  const qty = match[2] ? Number(match[2]) : 1;
  const item = list[index];
  if (!item) return reply(withBack(phone, msg(phone, "askMoreOrDone")));
  if (session.data.module === "GROCERY" && "inStock" in item && item.inStock === false) {
    return reply(
      withBack(
        phone,
        locale === "sw"
          ? `❌ *${item.name}* imeisha stoo — haiwezi kuongezwa.`
          : `❌ *${item.name}* is out of stock — cannot add.`
      )
    );
  }

  const cart = [...session.data.cart];
  const key = session.data.module === "GROCERY" ? "productId" : "menuItemId";
  const existing = cart.find((c) => (key === "productId" ? c.productId : c.menuItemId) === item.id);
  const unit = item.unit ?? "PIECE";
  const line = {
    [key]: item.id,
    name: item.name,
    price: Number(item.price),
    quantity: qty,
    unit,
  } as (typeof cart)[0];
  if (existing) existing.quantity += qty;
  else cart.push(line);

  patchSession(phone, "CHOOSING", {
    cart,
    activeSubscriptionId: session.data.activeSubscriptionId,
    membershipMode: session.data.membershipMode,
  });
  return reply(
    `${botMessage(locale, "itemAdded", {
      item: `${formatQuantity(qty, unit, locale)} ${item.name}`,
    })}\n\n${cartSummary(cart, locale)}\n\n${msg(phone, "askMoreOrDone")}`
  );
}

/** Keywords that restore the full (unfiltered) list after a name search. */
const SHOW_ALL_KEYWORDS = ["zote", "all", "onyesha zote", "show all"];

/**
 * Product search inside CHOOSING: text that is not a number filters the list
 * by name, so the customer can type a dish/product name instead of scrolling
 * a long numbered list (food windows, grocery, and the subscription basket
 * all share this one flow). Searches always run against the FULL list, so
 * narrowing and widening both work; "*zote*" restores everything. Numbers
 * then map to the currently shown (filtered) list.
 */
async function handleProductSearch(phone: string, query: string, reply: Reply) {
  const session = getSession(phone);
  const locale = sessionLocale(phone);
  const isGrocery = session.data.module === "GROCERY";
  const fullList =
    (isGrocery ? session.data.allGroceryProducts : session.data.allMenuItems) ??
    (isGrocery ? session.data.groceryProducts : session.data.menuItems) ??
    [];
  if (!fullList.length) return reply(msg(phone, "askMoreOrDone"));

  if (SHOW_ALL_KEYWORDS.includes(query)) {
    if (isGrocery) {
      patchSession(phone, "CHOOSING", {
        groceryProducts: fullList,
        allGroceryProducts: undefined,
        searchQuery: undefined,
      });
    } else {
      patchSession(phone, "CHOOSING", {
        menuItems: fullList,
        allMenuItems: undefined,
        searchQuery: undefined,
      });
    }
    return reply(
      `${botMessage(locale, "searchAllBack")}\n\n${renderProductList(fullList, locale, listHeader(isGrocery, locale))}`
    );
  }

  if (query.length < 2) return reply(withBack(phone, msg(phone, "askMoreOrDone")));

  const q = query.toLowerCase();
  const matches = fullList.filter((p) => p.name.toLowerCase().includes(q));
  if (!matches.length) {
    return reply(withBack(phone, botMessage(locale, "searchNoResults", { q: query })));
  }
  if (isGrocery) {
    patchSession(phone, "CHOOSING", {
      groceryProducts: matches,
      allGroceryProducts: fullList,
      searchQuery: query,
    });
  } else {
    patchSession(phone, "CHOOSING", {
      menuItems: matches,
      allMenuItems: fullList,
      searchQuery: query,
    });
  }
  return reply(
    `${botMessage(locale, "searchResults", { q: query, n: String(matches.length) })}\n\n${renderProductList(matches, locale, listHeader(isGrocery, locale))}`
  );
}

/** Heading for a re-rendered list after search (grocery keeps its default header). */
function listHeader(isGrocery: boolean, locale: AppLocale): string | undefined {
  if (isGrocery) return undefined;
  const { title, emoji } = moduleLabel("RESTAURANT", locale);
  return `${emoji} *${title}*`;
}

async function handleGroceryDelivery(phone: string, input: string, reply: Reply) {
  const session = getSession(phone);
  const locale = sessionLocale(phone);
  const slots = session.data.deliverySlots ?? [];
  const slot = slots[Number(input) - 1];
  if (!slot) {
    return reply(
      withBack(phone, renderWeeklyDeliverySlotsForOnDemand(phone, slots, locale))
    );
  }
  patchSession(phone, "ASK_ADDRESS", { scheduledFor: slot.deliveryAt });
  return reply(msg(phone, "addressHint"));
}

async function handleAddress(phone: string, address: string, reply: Reply) {
  const session = getSession(phone);
  const locale = sessionLocale(phone);
  const { userId, module, cart, activeSubscriptionId } = session.data;

  if (activeSubscriptionId && cart.length) {
    await api.updateSubscriptionBasket(
      activeSubscriptionId,
      cart.map((c) => ({ productId: c.productId!, quantity: c.quantity }))
    );
    patchSession(phone, "MENU", { cart: [], activeSubscriptionId: undefined, membershipMode: false });
    return reply(botMessage(locale, "basketUpdated"));
  }

  if (!userId || !module || !cart.length) {
    clearSession(phone);
    return reply(msg(phone, "fallback"));
  }

  const items = cart.map((c) => ({
    productId: c.productId,
    menuItemId: c.menuItemId,
    quantity: c.quantity,
  }));

  let summary = "";
  try {
    const quote = await api.quoteDelivery({ module, address, items });
    const deliveryLine = quote.freeDelivery
      ? locale === "sw"
        ? "🚚 Uwasilishaji: *BURE*"
        : "🚚 Delivery: *FREE*"
      : locale === "sw"
        ? `🚚 Uwasilishaji: *${formatTZS(quote.deliveryFee)}*`
        : `🚚 Delivery: *${formatTZS(quote.deliveryFee)}*`;
    const goodsLine =
      locale === "sw"
        ? `🧾 Bidhaa: *${formatTZS(quote.subtotal)}*`
        : `🧾 Items: *${formatTZS(quote.subtotal)}*`;
    const totalLine =
      locale === "sw"
        ? `💰 *Jumla: ${formatTZS(quote.total)}*`
        : `💰 *Total: ${formatTZS(quote.total)}*`;
    const freeHint =
      quote.amountToFreeDelivery && quote.amountToFreeDelivery > 0
        ? locale === "sw"
          ? `\n_Ongeza ${formatTZS(quote.amountToFreeDelivery)} zaidi → usafiri bure_`
          : `\n_Add ${formatTZS(quote.amountToFreeDelivery)} more for free delivery_`
        : "";
    summary = `\n\n${goodsLine}\n${deliveryLine}\n${totalLine}${freeHint}`;
  } catch {
    summary = "";
  }

  patchSession(phone, "ASK_EXTRA_DETAILS", { address });
  return reply(`${msg(phone, "extraDetailsHint")}${summary}`);
}

async function handleExtraDetails(phone: string, text: string, reply: Reply) {
  const session = getSession(phone);
  const locale = sessionLocale(phone);
  const trimmed = text.trim();

  if (trimmed === "0") {
    patchSession(phone, "ASK_ADDRESS", { note: undefined });
    return reply(msg(phone, "addressHint"));
  }

  if (trimmed.length < 3) {
    return reply(withBack(phone, msg(phone, "nameTooShort")));
  }

  patchSession(phone, "ASK_PAYMENT_TIMING", { note: trimmed });
  return submitOrderPayNow(phone, reply);
}

/** Place the order as PAY_NOW and go straight into the payment flow. */
async function submitOrderPayNow(phone: string, reply: Reply) {
  const session = getSession(phone);
  const locale = sessionLocale(phone);
  const { userId, module, cart, mealSlot, scheduledFor, address, note } = session.data;

  if (!userId || !module || !cart.length || !address || !note) {
    clearSession(phone);
    return reply(msg(phone, "fallback"));
  }

  const items = cart.map((c) => ({
    productId: c.productId,
    menuItemId: c.menuItemId,
    quantity: c.quantity,
  }));

  const checkout = await api.createOrder({
    userId,
    module,
    address,
    note,
    mealSlot,
    scheduledFor,
    items,
    paymentTiming: "PAY_NOW",
  });

  const { title, emoji } = moduleLabel(module, locale);
  const heading = `${botMessage(locale, "orderReceived")}\n${emoji} *${title}*`;
  return sendPaymentRequest(phone, checkout.id, Number(checkout.total), reply, heading, {
    isIntent: true,
  });
}

/** Legacy sessions persisted in ASK_PAYMENT_TIMING still finish with pay-now. */
async function handlePaymentTiming(phone: string, _input: string, reply: Reply) {
  return submitOrderPayNow(phone, reply);
}

async function handleEditBasketFinish(phone: string, reply: Reply) {
  const session = getSession(phone);
  const locale = sessionLocale(phone);
  const { activeSubscriptionId, cart } = session.data;
  if (!activeSubscriptionId || !cart.length) return reply(msg(phone, "fallback"));
  await api.updateSubscriptionBasket(
    activeSubscriptionId,
    cart.map((c) => ({ productId: c.productId!, quantity: c.quantity }))
  );
  patchSession(phone, "MENU", { cart: [], activeSubscriptionId: undefined, membershipMode: false });
  return reply(botMessage(locale, "basketUpdated"));
}

async function handleSubAddress(phone: string, address: string, reply: Reply) {
  const session = getSession(phone);
  const locale = sessionLocale(phone);
  const { userId, membershipPlan, preferredDayOfWeek, scheduledDeliveryDate, cart } = session.data;
  if (!userId || !membershipPlan || !cart.length) {
    clearSession(phone);
    return reply(msg(phone, "fallback"));
  }

  const result = await api.enrollMembership({
    userId,
    plan: membershipPlan,
    address,
    preferredDayOfWeek: membershipPlan === "MONTHLY" ? preferredDayOfWeek : undefined,
    scheduledDeliveryDate: membershipPlan === "WEEKLY" ? scheduledDeliveryDate : undefined,
    defaultBasket: cart.map((c) => ({ productId: c.productId!, quantity: c.quantity })),
    startNow: true,
  });

  const planLabel =
    membershipPlan === "WEEKLY"
      ? locale === "sw"
        ? "Kila Wiki"
        : "Weekly"
      : locale === "sw"
        ? "Kila Mwezi"
        : "Monthly";

  const perks: string[] = [];
  if (result.pricing?.discountAmount) {
    perks.push(`💸 ${result.pricing.discountPercent}% ${locale === "sw" ? "punguzo" : "off"}`);
  }

  if (result.checkoutIntentId) {
    const heading = botMessage(locale, "membershipReady", {
      plan: planLabel,
      schedule: result.deliverySchedule ?? "",
    });
    return sendPaymentRequest(
      phone,
      result.checkoutIntentId,
      Number(result.pricing?.total ?? 0),
      reply,
      heading + (perks.length ? `\n${perks.join("  ·  ")}` : ""),
      { isIntent: true }
    );
  }

  if (result.firstOrder && result.firstPayment) {
    const heading =
      botMessage(locale, "membershipReady", {
        plan: planLabel,
        schedule: result.deliverySchedule ?? "",
      }) + (perks.length ? `\n${perks.join("  ·  ")}` : "");

    return sendPaymentRequest(phone, result.firstOrder.id, Number(result.firstOrder.total), reply, heading);
  }

  patchSession(phone, "MENU", { cart: [], membershipMode: false });
  return reply(
    botMessage(locale, "membershipReady", {
      plan: planLabel,
      schedule: result.deliverySchedule ?? "",
    })
  );
}

async function handlePaymentProof(phone: string, reference: string, reply: Reply) {
  return finishPaymentProof(phone, reference, reply);
}

function renderProductList(
  products: { name: string; price: string; unit?: string; inStock?: boolean }[],
  locale: AppLocale,
  header?: string
) {
  const { title, emoji } = moduleLabel("GROCERY", locale);
  const head = header ?? `${emoji} *${title}*`;
  const prompt =
    locale === "sw"
      ? "👉 Andika *namba* kuongeza · andika *jina* kutafuta · *maliza* ukimaliza"
      : "👉 Reply with a *number* to add · type a *name* to search · *done* when finished";
  const oosLabel = locale === "sw" ? " (imeisha)" : " (out of stock)";
  return `${head}\n${numberedList(
    products.map((p) => {
      const line = `${p.name} — ${formatPricePerUnit(Number(p.price), p.unit ?? "PIECE", locale)}`;
      return p.inStock === false ? `${line}${oosLabel}` : line;
    })
  )}\n\n${prompt}\n${botMessage(locale, "backHint")}`;
}

function cartSummary(cart: { name: string; price: number; quantity: number; unit?: string }[], locale: AppLocale) {
  const lines = cart.map(
    (c) => `• ${formatQuantity(c.quantity, c.unit ?? "PIECE", locale)} ${c.name} = ${formatTZS(c.price * c.quantity)}`
  );
  const total = cart.reduce((s, c) => s + c.price * c.quantity, 0);
  const label = locale === "sw" ? "Kikapu" : "Cart";
  const totalLabel = locale === "sw" ? "Jumla" : "Total";
  return `🛒 *${label}:*\n${lines.join("\n")}\n${totalLabel}: *${formatTZS(total)}*`;
}
