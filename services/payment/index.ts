import { prisma, type Prisma } from "@monana/db";
import { genOrderRef, normalizePaymentProofReference, paginatedResult, paymentReferenceDuplicateMessage, paymentReferenceInvalidMessage, needsPayOnDeliveryApproval, type PaginationParams } from "@monana/utils";

const PROOF_REFERENCE_STATUSES = ["AWAITING_CONFIRMATION", "PAID", "REFUNDED"] as const;

async function assertPaymentReferenceAvailable(
  tx: Prisma.TransactionClient,
  reference: string,
  paymentId: string,
  userId: string,
  userLocale?: string | null
) {
  if (reference === "MANUAL") return;

  const duplicate = await tx.payment.findFirst({
    where: {
      id: { not: paymentId },
      status: { in: [...PROOF_REFERENCE_STATUSES] },
      reference: { equals: reference, mode: "insensitive" },
    },
    select: { userId: true },
  });

  if (duplicate) {
    const locale = userLocale === "en" ? "en" : "sw";
    throw new Error(paymentReferenceDuplicateMessage(duplicate.userId === userId, locale));
  }
}

export async function createPaymentRequest(orderId: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) throw new Error("Oda haipatikani");

  if (order.paymentTiming === "PAY_ON_DELIVERY" && !["ON_THE_WAY", "DELIVERED"].includes(order.status)) {
    throw new Error("Omba kulipia baada ya kupokea mzigo wako");
  }

  const existing = await prisma.payment.findUnique({ where: { orderId } });
  if (existing) {
    if (existing.status === "FAILED") {
      return prisma.payment.update({
        where: { id: existing.id },
        data: { status: "PENDING", reference: genOrderRef() },
      });
    }
    return existing;
  }

  return prisma.payment.create({
    data: {
      orderId: order.id,
      userId: order.userId,
      amount: order.total,
      method: "MANUAL_LIPA_NAMBA",
      status: "PENDING",
      reference: genOrderRef(),
    },
  });
}

export async function submitManualPayment(paymentId: string, reference: string) {
  const normalized = normalizePaymentProofReference(reference);

  return prisma.$transaction(async (tx) => {
    const payment = await tx.payment.findUnique({
      where: { id: paymentId },
      include: { user: { select: { locale: true } } },
    });
    if (!payment) throw new Error("Malipo hayapatikani");
    if (!normalized) {
      const locale = payment.user?.locale === "en" ? "en" : "sw";
      throw new Error(paymentReferenceInvalidMessage(locale));
    }
    if (payment.status !== "PENDING") {
      throw new Error(`Malipo tayari ${payment.status}`);
    }

    await assertPaymentReferenceAvailable(
      tx,
      normalized,
      paymentId,
      payment.userId,
      payment.user?.locale
    );

    try {
      return await tx.payment.update({
        where: { id: paymentId },
        data: { status: "AWAITING_CONFIRMATION", reference: normalized },
      });
    } catch (err) {
      if (
        err instanceof Error &&
        (err.message.includes("Payment_proof_reference_unique") ||
          err.message.includes("unique constraint"))
      ) {
        const locale = payment.user?.locale === "en" ? "en" : "sw";
        throw new Error(paymentReferenceDuplicateMessage(false, locale));
      }
      throw err;
    }
  });
}

export async function confirmPayment(paymentId: string) {
  const existing = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: { order: { select: { status: true, paymentTiming: true, submittedAt: true } } },
  });
  if (!existing) throw new Error("Malipo hayapatikani");

  const payment = await prisma.payment.update({
    where: { id: paymentId },
    data: { status: "PAID" },
  });

  const orderUpdate: { status?: "CONFIRMED"; submittedAt?: Date } = {};
  if (existing.order.paymentTiming === "PAY_ON_DELIVERY") {
    if (existing.order.status === "PENDING" && existing.order.submittedAt) {
      orderUpdate.status = "CONFIRMED";
    }
  } else {
    orderUpdate.status = "CONFIRMED";
    orderUpdate.submittedAt = new Date();
  }

  if (Object.keys(orderUpdate).length) {
    await prisma.order.update({
      where: { id: payment.orderId },
      data: orderUpdate,
    });
  }

  return payment;
}

export async function failPayment(paymentId: string) {
  const existing = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: { order: { select: { paymentTiming: true, submittedAt: true, status: true } } },
  });
  if (!existing) throw new Error("Malipo hayapatikani");

  const payment = await prisma.payment.update({
    where: { id: paymentId },
    data: { status: "FAILED" },
  });

  if (existing.order.paymentTiming === "PAY_ON_DELIVERY" && needsPayOnDeliveryApproval(existing.order)) {
    await prisma.order.update({
      where: { id: payment.orderId },
      data: {
        paymentTiming: "PAY_NOW",
        payOnDeliveryRejectedAt: new Date(),
      },
    });
  }

  return payment;
}

/** Customer requests payment after receiving cargo (pay-on-delivery orders). */
export async function requestPayOnDeliveryPayment(orderId: string, reference: string) {
  const normalized = normalizePaymentProofReference(reference);

  return prisma.$transaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      include: { payment: true, user: { select: { locale: true } } },
    });
    if (!order) throw new Error("Oda haipatikani");
    if (!normalized) {
      const locale = order.user?.locale === "en" ? "en" : "sw";
      throw new Error(paymentReferenceInvalidMessage(locale));
    }
    if (order.paymentTiming !== "PAY_ON_DELIVERY") {
      throw new Error("Oda hii si ya kulipia ukifika mzigo");
    }
    if (!order.submittedAt) {
      throw new Error("Oda bado inasubiri idhini ya admin");
    }
    if (!["ON_THE_WAY", "DELIVERED"].includes(order.status)) {
      throw new Error("Omba kulipia baada ya kupokea mzigo wako");
    }
    if (order.payment?.status === "AWAITING_CONFIRMATION") {
      throw new Error("Ombi la malipo tayari limetumwa — subiri uthibitisho");
    }
    if (order.payment?.status === "PAID") {
      throw new Error("Oda hii tayari imelipwa");
    }

    await assertPaymentReferenceAvailable(
      tx,
      normalized,
      order.payment?.id ?? "new",
      order.userId,
      order.user?.locale
    );

    if (order.payment) {
      try {
        return await tx.payment.update({
          where: { id: order.payment.id },
          data: { status: "AWAITING_CONFIRMATION", reference: normalized },
        });
      } catch (err) {
        if (
          err instanceof Error &&
          (err.message.includes("Payment_proof_reference_unique") ||
            err.message.includes("unique constraint"))
        ) {
          const locale = order.user?.locale === "en" ? "en" : "sw";
          throw new Error(paymentReferenceDuplicateMessage(false, locale));
        }
        throw err;
      }
    }

    try {
      return await tx.payment.create({
        data: {
          orderId: order.id,
          userId: order.userId,
          amount: order.total,
          method: "MANUAL_LIPA_NAMBA",
          status: "AWAITING_CONFIRMATION",
          reference: normalized,
        },
      });
    } catch (err) {
      if (
        err instanceof Error &&
        (err.message.includes("Payment_proof_reference_unique") ||
          err.message.includes("unique constraint"))
      ) {
        const locale = order.user?.locale === "en" ? "en" : "sw";
        throw new Error(paymentReferenceDuplicateMessage(false, locale));
      }
      throw err;
    }
  });
}

export async function getPayment(paymentId: string) {
  return prisma.payment.findUnique({
    where: { id: paymentId },
    include: {
      order: { include: { items: true } },
      user: { select: { id: true, name: true, phone: true } },
    },
  });
}

export async function listPayments(
  status?: "PENDING" | "AWAITING_CONFIRMATION" | "PAID" | "FAILED" | "REFUNDED",
  params?: PaginationParams & { q?: string; module?: "RESTAURANT" | "GROCERY" | "CATERING" }
) {
  const clauses: Record<string, unknown>[] = [];
  if (status) clauses.push({ status });
  if (params?.module) clauses.push({ order: { module: params.module } });

  const term = params?.q?.trim();
  if (term) {
    clauses.push({
      OR: [
        { reference: { contains: term, mode: "insensitive" } },
        { orderId: { contains: term, mode: "insensitive" } },
        { user: { phone: { contains: term } } },
        { user: { name: { contains: term, mode: "insensitive" } } },
      ],
    });
  }

  const where = clauses.length ? { AND: clauses } : {};
  const include = {
    order: {
      select: {
        id: true,
        module: true,
        total: true,
        subtotal: true,
        deliveryFee: true,
        status: true,
        paymentTiming: true,
        submittedAt: true,
        createdAt: true,
        updatedAt: true,
        scheduledFor: true,
        payOnDeliveryRejectedAt: true,
        address: true,
        note: true,
        channel: true,
        orderType: true,
        subscriptionId: true,
        items: true,
        subscription: { include: { package: true } },
      },
    },
    user: { select: { id: true, name: true, phone: true, email: true } },
  };

  if (!params?.page && !params?.limit) {
    return prisma.payment.findMany({ where, include, orderBy: { createdAt: "desc" } });
  }

  const page = Math.max(1, params.page ?? 1);
  const limit = Math.min(100, Math.max(1, params.limit ?? 20));
  const skip = (page - 1) * limit;
  const [items, total] = await Promise.all([
    prisma.payment.findMany({ where, skip, take: limit, include, orderBy: { createdAt: "desc" } }),
    prisma.payment.count({ where }),
  ]);
  return paginatedResult(items, total, page, limit);
}

// ===================== SNIPPE / GATEWAY PAYMENTS =====================

export {
  SNIPPE_API_VERSION,
  SNIPPE_DEFAULT_BASE_URL,
  createSnippeMobilePayment,
  getSnippePayment,
  isSnippeConfigured,
  mapSnippeStatus,
  parseSnippeWebhookEvent,
  pushSnippePayment,
  snippeIdempotencyKey,
  snippePhone,
  verifySnippeWebhookSignature,
  type SnippePayment,
  type SnippeWebhookEvent,
} from "./snippe";

const GATEWAY_PROVIDER = "SNIPPE";

/** Ensure an Order has a pending SNIPPE Payment row (re-used when retrying). */
export async function prepareSnippeOrderPayment(orderId: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId }, include: { payment: true } });
  if (!order) throw new Error("Oda haipatikani");
  if (order.status === "CANCELLED") throw new Error("Oda hii ilifutwa");
  if (
    order.paymentTiming === "PAY_ON_DELIVERY" &&
    !["ON_THE_WAY", "DELIVERED"].includes(order.status)
  ) {
    throw new Error("Omba kulipia baada ya kupokea mzigo wako");
  }
  if (order.payment?.status === "PAID") return order.payment;

  if (order.payment) {
    return prisma.payment.update({
      where: { id: order.payment.id },
      data: {
        method: "SNIPPE",
        provider: GATEWAY_PROVIDER,
        status: "PENDING",
        failureReason: null,
      },
    });
  }

  return prisma.payment.create({
    data: {
      orderId: order.id,
      userId: order.userId,
      amount: order.total,
      method: "SNIPPE",
      provider: GATEWAY_PROVIDER,
      status: "PENDING",
      reference: genOrderRef(),
    },
  });
}

/** Mark a CheckoutIntent as paying through SNIPPE (accepts retries). */
export async function prepareSnippeIntentPayment(intentId: string) {
  const intent = await prisma.checkoutIntent.findUnique({ where: { id: intentId } });
  if (!intent) throw new Error("Checkout haipatikani");
  if (intent.consumedAt) throw new Error("Malipo tayari yamewasilishwa");
  if (intent.expiresAt <= new Date()) {
    throw new Error("Muda wa malipo umepita. Tengeneza oda mpya.");
  }
  return prisma.checkoutIntent.update({
    where: { id: intentId },
    data: { paymentProvider: GATEWAY_PROVIDER, failureReason: null },
  });
}

export async function attachSnippeReferenceToOrder(
  paymentId: string,
  input: { providerReference: string; payerPhone: string }
) {
  return prisma.payment.update({
    where: { id: paymentId },
    data: {
      provider: GATEWAY_PROVIDER,
      providerReference: input.providerReference,
      payerPhone: input.payerPhone,
    },
  });
}

export async function attachSnippeReferenceToIntent(
  intentId: string,
  input: { providerReference: string; payerPhone: string }
) {
  return prisma.checkoutIntent.update({
    where: { id: intentId },
    data: {
      paymentProvider: GATEWAY_PROVIDER,
      providerReference: input.providerReference,
      payerPhone: input.payerPhone,
    },
  });
}

export async function findPaymentByProviderReference(reference: string) {
  return prisma.payment.findUnique({
    where: { providerReference: reference },
    include: {
      order: { select: { id: true, module: true, total: true, status: true, paymentTiming: true } },
      user: { select: { id: true, name: true, phone: true, locale: true } },
    },
  });
}

export async function findIntentByProviderReference(reference: string) {
  return prisma.checkoutIntent.findFirst({
    where: { providerReference: reference },
    include: { user: { select: { id: true, name: true, phone: true, locale: true } } },
  });
}

/** Pending gateway payments worth polling (Snippe expires payments after 4h). */
export async function listPendingSnippePayments(maxAgeHours = 6) {
  return prisma.payment.findMany({
    where: {
      provider: GATEWAY_PROVIDER,
      status: "PENDING",
      providerReference: { not: null },
      createdAt: { gte: new Date(Date.now() - maxAgeHours * 3600_000) },
    },
    select: { id: true, orderId: true, providerReference: true, status: true },
    take: 50,
  });
}

export async function listPendingSnippeIntents(maxAgeHours = 6) {
  return prisma.checkoutIntent.findMany({
    where: {
      paymentProvider: GATEWAY_PROVIDER,
      providerReference: { not: null },
      consumedAt: null,
      expiresAt: { gt: new Date() },
      createdAt: { gte: new Date(Date.now() - maxAgeHours * 3600_000) },
    },
    select: { id: true, providerReference: true },
    take: 50,
  });
}

export async function markSnippePaymentFailure(paymentId: string, reason?: string | null) {
  return prisma.payment.update({
    where: { id: paymentId },
    data: { status: "FAILED", failureReason: reason ?? null },
  });
}

export async function markSnippePaymentPaid(paymentId: string, paidAt?: Date) {
  return prisma.payment.update({
    where: { id: paymentId },
    data: { status: "PAID", paidAt: paidAt ?? new Date(), failureReason: null },
  });
}

export async function markSnippeIntentFailure(intentId: string, reason?: string | null) {
  return prisma.checkoutIntent.update({
    where: { id: intentId },
    data: { failureReason: reason ?? null },
  });
}
