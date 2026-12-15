import { botMessage } from "@monana/i18n";
import { normalizePaymentProofReference, paymentReferenceInvalidMessage } from "@monana/utils";
import { getSession, patchSession, sessionLocale } from "../services/session.service";
import { api } from "../services/api.service";
import { sendImageDataUrl } from "../connection/whatsapp";
import { formatTZS } from "../utils/formatter";

type Reply = (text: string) => Promise<void>;

/**
 * Start a payment: asks which number to pay with first (B4), then creates the
 * payment request. The customer can always exit with 0 / menu (order.handler).
 * - SNIPPE mode: a mobile-money request (USSD push) is sent to the chosen number.
 * - MANUAL mode: Lipa Namba instructions + optional QR.
 */
export async function sendPaymentRequest(
  phone: string,
  checkoutId: string,
  total: number,
  reply: Reply,
  heading?: string,
  options?: { isIntent?: boolean }
) {
  const locale = sessionLocale(phone);
  const session = getSession(phone);
  const isIntent = options?.isIntent ?? false;

  // Park the pending payment on the session; nothing is created until the
  // customer confirms which number pays. Resume later via "lipa".
  patchSession(phone, "CHOOSING_PAY_PHONE", {
    ...session.data,
    orderId: isIntent ? undefined : checkoutId,
    intentId: isIntent ? checkoutId : undefined,
    paymentId: undefined,
    paymentProvider: undefined,
    payAmount: total,
    payHeading: heading,
    payerPhone: undefined,
  });

  return reply(botMessage(locale, "payChoosePhone", { phone }));
}

/** Continue the parked payment using the chosen payer number. */
export async function startPaymentWithPayerPhone(
  phone: string,
  payerPhone: string,
  reply: Reply
): Promise<void> {
  const session = getSession(phone);
  const checkoutId = session.data.intentId ?? session.data.orderId;
  const total = session.data.payAmount;
  if (!checkoutId || total == null) {
    patchSession(phone, "MENU", { payHeading: undefined });
    return reply(botMessage(sessionLocale(phone), "fallback"));
  }
  const isIntent = !session.data.orderId;
  return createPaymentRequest(phone, checkoutId, total, payerPhone, reply, {
    heading: session.data.payHeading ?? undefined,
    isIntent,
  });
}

/**
 * Send a payment request for real: SNIPPE USSD push or MANUAL Lipa Namba.
 */
async function createPaymentRequest(
  phone: string,
  checkoutId: string,
  total: number,
  payerPhone: string,
  reply: Reply,
  options: { heading?: string; isIntent?: boolean }
) {
  const locale = sessionLocale(phone);
  const isIntent = options.isIntent ?? false;
  const pay = await api.createPayment(
    isIntent ? { intentId: checkoutId, phone: payerPhone } : { orderId: checkoutId, phone: payerPhone },
    locale
  );
  const session = getSession(phone);
  const provider = pay.provider === "SNIPPE" ? "SNIPPE" : "MANUAL";
  patchSession(phone, "AWAIT_PAYMENT", {
    ...session.data,
    orderId: isIntent ? undefined : checkoutId,
    intentId: isIntent ? checkoutId : undefined,
    paymentId: pay.payment.id,
    membershipMode: false,
    paymentProvider: provider,
    payAmount: total,
    payerPhone: pay.push?.phone ?? payerPhone,
  });

  if (provider === "SNIPPE") {
    const message = botMessage(locale, "payPushSent", {
      amount: formatTZS(total),
      phone: pay.push?.phone ?? payerPhone,
    });
    return reply(options.heading ? `${options.heading}\n\n${message}` : message);
  }

  if (!pay.instructions) {
    return reply(botMessage(locale, "payNoQr"));
  }

  const ref = `#${checkoutId.slice(-6).toUpperCase()}`;
  const amount = formatTZS(total);
  const instructions = botMessage(locale, "payInstructions", {
    ref,
    amount,
    lipa: pay.instructions.lipaNamba,
    name: pay.instructions.name,
  });

  await reply(options.heading ? `${options.heading}\n\n${instructions}` : instructions);

  if (pay.qrDataUrl) {
    try {
      await sendImageDataUrl(phone, pay.qrDataUrl, botMessage(locale, "payQrCaption", { amount }));
      return;
    } catch {
      // fall through
    }
  }
  await reply(botMessage(locale, "payNoQr"));
}

/** After payment proof: keep login session, return to menu. */
export async function finishPaymentProof(phone: string, reference: string, reply: Reply) {
  const session = getSession(phone);
  const locale = session.data.locale ?? "en";
  const keep = {
    locale: session.data.locale,
    userId: session.data.userId,
    userName: session.data.userName,
    token: session.data.token,
    botMenu: session.data.botMenu,
  };

  try {
    const ref = normalizePaymentProofReference(reference);
    if (!ref) {
      throw new Error(paymentReferenceInvalidMessage(locale));
    }
    if (session.data.intentId) {
      await api.submitPayment({ intentId: session.data.intentId, reference: ref });
    } else if (session.data.paymentId) {
      await api.submitPayment({ paymentId: session.data.paymentId, reference: ref });
    } else {
      throw new Error(botMessage(locale, "paymentRefRejected"));
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : botMessage(locale, "paymentRefRejected");
    return reply(`❌ ${message}`);
  }

  patchSession(phone, "MENU", {
    ...keep,
    cart: [],
    orderId: undefined,
    intentId: undefined,
    paymentId: undefined,
    paymentProvider: undefined,
    payAmount: undefined,
    membershipMode: false,
    activeSubscriptionId: undefined,
    groceryPackages: undefined,
    selectedPackageId: undefined,
    payHeading: undefined,
    payerPhone: undefined,
  });
  return reply(botMessage(locale, "paid"));
}
