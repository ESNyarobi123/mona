/**
 * Shared Snippe payment processing — used by the webhook, status polling and
 * the cron safety net. Idempotent: repeated webhooks/status reads never
 * double-confirm or double-notify.
 */
import { prisma } from "@monana/db";
import { getPlatformSettings } from "@monana/settings";
import {
  confirmPayment,
  findIntentByProviderReference,
  findPaymentByProviderReference,
  getSnippePayment,
  listPendingSnippeIntents,
  listPendingSnippePayments,
  mapSnippeStatus,
  markSnippeIntentFailure,
} from "@monana/payment";
import { fulfillCheckoutIntent } from "@monana/orders";
import { activateSubscriptionAfterPayment } from "@monana/grocery";
import { markCateringPaidAndConfirm } from "@monana/catering";
import { markSocialOrderPaidAndStartKitchen } from "@monana/restaurant";
import {
  notifyAdminEmergencyOrder,
  notifyAdminNewOrder,
  notifyAdminSnippePaymentCompleted,
  notifyCustomerOrderReceived,
  notifyCustomerSnippePaymentCompleted,
  notifyCustomerSnippePaymentFailed,
} from "./whatsapp";

export type SnippeProcessResult = {
  status: "PAID" | "FAILED" | "PENDING";
  orderId?: string;
  intentId?: string;
};

type PaymentRow = NonNullable<Awaited<ReturnType<typeof findPaymentByProviderReference>>>;
type IntentRow = NonNullable<Awaited<ReturnType<typeof findIntentByProviderReference>>>;

/** Subscription / catering / social-order side effects after payment is PAID. */
async function applyPaidSideEffects(orderId: string) {
  await activateSubscriptionAfterPayment(orderId);
  await markSocialOrderPaidAndStartKitchen(orderId);
  await markCateringPaidAndConfirm(orderId);
}

async function processOrderPayment(payment: PaymentRow, mapped: "PAID" | "FAILED") {
  if (payment.status === "PAID") {
    return { status: "PAID" as const, orderId: payment.orderId };
  }

  if (mapped === "FAILED") {
    const claim = await prisma.payment.updateMany({
      where: { id: payment.id, status: "PENDING" },
      data: { status: "FAILED", failureReason: payment.failureReason ?? null },
    });
    if (claim.count > 0 && payment.user?.phone) {
      await notifyCustomerSnippePaymentFailed({
        phone: payment.user.phone,
        orderId: payment.orderId,
      });
    }
    return { status: "FAILED" as const, orderId: payment.orderId };
  }

  // Atomic claim — a duplicate webhook/poll never double-confirms or double-notifies.
  const claim = await prisma.payment.updateMany({
    where: { id: payment.id, status: { not: "PAID" } },
    data: { status: "PAID", paidAt: new Date(), failureReason: null },
  });
  await confirmPayment(payment.id);
  await applyPaidSideEffects(payment.orderId);

  if (claim.count > 0) {
    if (payment.user?.phone) {
      await notifyCustomerSnippePaymentCompleted({
        phone: payment.user.phone,
        orderId: payment.orderId,
        amount: Number(payment.amount),
      });
    }
    await notifyAdminSnippePaymentCompleted({
      orderId: payment.orderId,
      amount: Number(payment.amount),
      reference: payment.providerReference ?? "",
      payerPhone: payment.payerPhone,
      module: payment.order?.module ?? null,
      customer: payment.user ? { name: payment.user.name, phone: payment.user.phone } : null,
    });
  }

  return { status: "PAID" as const, orderId: payment.orderId };
}

async function processIntentPayment(intent: IntentRow, mapped: "PAID" | "FAILED") {
  if (mapped === "FAILED") {
    if (!intent.consumedAt) {
      await markSnippeIntentFailure(intent.id, intent.failureReason);
      if (intent.user?.phone) {
        await notifyCustomerSnippePaymentFailed({ phone: intent.user.phone });
      }
    }
    return { status: "FAILED" as const, intentId: intent.id };
  }

  // Already fulfilled — return the existing order.
  if (intent.consumedAt && intent.orderId) {
    const existing = await prisma.payment.findUnique({ where: { orderId: intent.orderId } });
    if (existing && existing.status !== "PAID") {
      await confirmPayment(existing.id);
      await applyPaidSideEffects(intent.orderId);
    }
    return { status: "PAID" as const, intentId: intent.id, orderId: intent.orderId };
  }

  const reference = intent.providerReference ?? "";
  const { order, payment } = await fulfillCheckoutIntent(intent.id, reference, {
    provider: "SNIPPE",
    providerReference: reference,
    payerPhone: intent.payerPhone ?? "",
  });

  await confirmPayment(payment.id);
  await applyPaidSideEffects(order.id);

  const user = intent.user;
  if (user) {
    const commonOrderInfo = {
      id: order.id,
      channel: order.channel,
      total: Number(order.total),
      address: order.address,
      note: order.note,
      customer: user,
      items: order.items.map((i) => ({
        name: i.name,
        quantity: Number(i.quantity),
        price: Number(i.price),
      })),
    };
    if (order.isEmergency) {
      await notifyAdminEmergencyOrder({
        ...commonOrderInfo,
        emergencyFee: Number(order.emergencyFee ?? 0),
        scheduledFor: order.scheduledFor,
      });
    } else {
      await notifyAdminNewOrder({
        ...commonOrderInfo,
        module: order.module,
        mealSlot: order.mealSlot,
      });
    }
  }
  await notifyAdminSnippePaymentCompleted({
    orderId: order.id,
    amount: Number(payment.amount),
    reference,
    payerPhone: intent.payerPhone,
    module: order.module,
    customer: user ? { name: user.name, phone: user.phone } : null,
  });
  if (user?.phone) {
    await notifyCustomerOrderReceived({
      phone: user.phone,
      orderId: order.id,
      total: Number(order.total),
    });
    await notifyCustomerSnippePaymentCompleted({
      phone: user.phone,
      orderId: order.id,
      amount: Number(order.total),
    });
  }

  return { status: "PAID" as const, intentId: intent.id, orderId: order.id };
}

/** Serialize concurrent processing of the same reference (webhook vs. polling). */
const inflight = new Map<string, Promise<SnippeProcessResult | null>>();

export function processSnippeReference(params: {
  reference: string;
  status?: string | null;
  failureReason?: string | null;
  metadata?: Record<string, unknown> | null;
}): Promise<SnippeProcessResult | null> {
  const key = params.reference?.trim();
  if (!key) return Promise.resolve(null);
  const existing = inflight.get(key);
  if (existing) return existing;

  const task = processSnippeReferenceInner(params).finally(() => {
    if (inflight.get(key) === task) inflight.delete(key);
  });
  inflight.set(key, task);
  return task;
}

/**
 * Process one Snippe payment reference.
 * - `status` from a webhook event; when omitted the status is fetched from Snippe.
 * Returns null when the reference does not belong to this system.
 */
async function processSnippeReferenceInner(params: {
  reference: string;
  status?: string | null;
  failureReason?: string | null;
  metadata?: Record<string, unknown> | null;
}): Promise<SnippeProcessResult | null> {
  const reference = params.reference?.trim();
  if (!reference) return null;

  const settings = await getPlatformSettings();
  if (settings.paymentProvider !== "SNIPPE" || !settings.snippeApiKey) return null;

  let status = params.status ?? null;
  if (!status) {
    const remote = await getSnippePayment({
      apiKey: settings.snippeApiKey,
      reference,
    });
    if (!remote) return null;
    status = remote.status;
  }

  const mapped = mapSnippeStatus(status);

  const payment = await findPaymentByProviderReference(reference);
  if (payment) {
    if (mapped === "PENDING") {
      return { status: "PENDING", orderId: payment.orderId };
    }
    return processOrderPayment(
      params.failureReason && !payment.failureReason
        ? { ...payment, failureReason: params.failureReason }
        : payment,
      mapped
    );
  }

  const intent = await findIntentByProviderReference(reference);
  if (intent) {
    if (mapped === "PENDING") {
      return { status: "PENDING", intentId: intent.id };
    }
    return processIntentPayment(
      params.failureReason && !intent.failureReason
        ? { ...intent, failureReason: params.failureReason }
        : intent,
      mapped
    );
  }

  // Metadata fallback: webhook may arrive before our DB stored the reference.
  const metaIntentId =
    params.metadata && typeof params.metadata.intentId === "string"
      ? params.metadata.intentId
      : null;
  if (metaIntentId) {
    const intentById = await prisma.checkoutIntent.findUnique({
      where: { id: metaIntentId },
      include: { user: { select: { id: true, name: true, phone: true, locale: true } } },
    });
    if (intentById) {
      const linked = intentById.providerReference
        ? intentById
        : await prisma.checkoutIntent.update({
            where: { id: intentById.id },
            data: {
              paymentProvider: "SNIPPE",
              providerReference: reference,
            },
            include: { user: { select: { id: true, name: true, phone: true, locale: true } } },
          });
      if (mapped === "PENDING") return { status: "PENDING", intentId: linked.id };
      return processIntentPayment(linked, mapped);
    }
  }

  const metaOrderId =
    params.metadata && typeof params.metadata.orderId === "string"
      ? params.metadata.orderId
      : null;
  if (metaOrderId) {
    const paymentByOrder = await prisma.payment.findUnique({
      where: { orderId: metaOrderId },
      include: {
        order: { select: { id: true, module: true, total: true, status: true, paymentTiming: true } },
        user: { select: { id: true, name: true, phone: true, locale: true } },
      },
    });
    if (paymentByOrder) {
      const linked = paymentByOrder.providerReference
        ? paymentByOrder
        : await prisma.payment.update({
            where: { id: paymentByOrder.id },
            data: {
              provider: "SNIPPE",
              providerReference: reference,
              payerPhone: paymentByOrder.payerPhone ?? null,
            },
            include: {
              order: {
                select: { id: true, module: true, total: true, status: true, paymentTiming: true },
              },
              user: { select: { id: true, name: true, phone: true, locale: true } },
            },
          });
      if (mapped === "PENDING") return { status: "PENDING", orderId: linked.orderId };
      return processOrderPayment(linked, mapped);
    }
  }

  return null;
}

/** Safety net: re-check pending gateway payments (webhook may be missed). */
export async function pollPendingSnippePayments(limit = 20) {
  const settings = await getPlatformSettings();
  if (settings.paymentProvider !== "SNIPPE" || !settings.snippeApiKey) {
    return { checked: 0, paid: 0, failed: 0 };
  }

  const [payments, intents] = await Promise.all([
    listPendingSnippePayments(),
    listPendingSnippeIntents(),
  ]);
  const references = [
    ...payments.map((p) => p.providerReference),
    ...intents.map((i) => i.providerReference),
  ]
    .filter((r): r is string => Boolean(r))
    .slice(0, limit);

  let paid = 0;
  let failed = 0;
  for (const reference of references) {
    try {
      const result = await processSnippeReference({ reference });
      if (result?.status === "PAID") paid += 1;
      if (result?.status === "FAILED") failed += 1;
    } catch (err) {
      console.error("[snippe] poll failed for", reference, err);
    }
  }
  return { checked: references.length, paid, failed };
}
