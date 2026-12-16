import { prisma, type Prisma, type BusinessModule, type MealSlot } from "@monana/db";
import { createOrderSchema } from "@monana/types";
import { computeDeliveryQuote, getPlatformSettings } from "@monana/settings";
import {
  computePackageLinePricing,
  genOrderRef,
  normalizePaymentProofReference,
  parsePackageItems,
  paymentReferenceDuplicateMessage,
  paymentReferenceInvalidMessage,
  validateGroceryScheduledFor,
} from "@monana/utils";
import { assertMealSlotOpen } from "../restaurant/meal-slots";
import { enqueueKitchen } from "../restaurant/kitchen-queue";

export type CreateOrderArgs = {
  userId: string;
  module: BusinessModule;
  channel?: "WEB" | "WHATSAPP";
  items?: { productId?: string; menuItemId?: string; quantity: number }[];
  /** One-off GroceryPackage purchase (no subscription created). */
  packageId?: string;
  address?: string;
  note?: string;
  giftToName?: string;
  giftToPhone?: string;
  mealSlot?: MealSlot;
  subscriptionId?: string;
  scheduledFor?: string;
  paymentTiming?: "PAY_NOW" | "PAY_ON_DELIVERY";
  /** Emergency grocery order — deliver today, bypasses delivery-day/cutoff rules */
  isEmergency?: boolean;
};

const CHECKOUT_INTENT_TTL_HOURS = 24;

export type CheckoutIntentLineItem = {
  productId: string | null;
  menuItemId: string | null;
  name: string;
  unit: string;
  price: number;
  quantity: number;
};

export type CheckoutIntentPayload = {
  userId: string;
  module: BusinessModule;
  channel: "WEB" | "WHATSAPP";
  address?: string;
  note?: string;
  giftToName?: string;
  giftToPhone?: string;
  packageId?: string;
  /** Package cutoff used to validate scheduledFor at fulfilment time. */
  packageOrderCutoffHours?: number;
  mealSlot?: MealSlot;
  subscriptionId?: string;
  scheduledFor?: string;
  lineItems: CheckoutIntentLineItem[];
  subtotal: number;
  deliveryFee: number;
  deliveryZoneId?: string | null;
  isEmergency?: boolean;
  /** TZS — charged on top of subtotal + deliveryFee for emergency grocery orders */
  emergencyFee?: number;
};

async function resolveLineItem(it: { productId?: string; menuItemId?: string; quantity: number }) {
  if (it.menuItemId) {
    const item = await prisma.menuItem.findUnique({ where: { id: it.menuItemId } });
    if (!item || !item.available) throw new Error(`Kipengele cha menyu hakipatikani: ${it.menuItemId}`);
    return {
      menuItemId: item.id,
      productId: null as string | null,
      name: item.name,
      unit: item.unit,
      price: Number(item.price),
      quantity: it.quantity,
    };
  }
  if (it.productId) {
    const p = await prisma.product.findUnique({ where: { id: it.productId } });
    if (!p || !p.available) throw new Error(`Bidhaa haipatikani: ${it.productId}`);
    if (!p.inStock) throw new Error(`"${p.name}" imeisha stoo — haiwezi kuongezwa kwenye oda.`);
    return {
      productId: p.id,
      menuItemId: null as string | null,
      name: p.name,
      unit: p.unit,
      price: Number(p.price),
      quantity: it.quantity,
    };
  }
  throw new Error("Kila item lazima iwe na productId au menuItemId");
}

export type ResolvedOrderPackage = {
  id: string;
  orderCutoffHours: number;
  freeDelivery: boolean;
};

/**
 * Resolve order line items. A GroceryPackage one-off order snapshots the
 * package's items at their current package-discounted unit prices.
 */
export async function resolveOrderLines(input: {
  module: BusinessModule;
  items?: { productId?: string; menuItemId?: string; quantity: number }[];
  packageId?: string;
}): Promise<{ lineItems: CheckoutIntentLineItem[]; package: ResolvedOrderPackage | null }> {
  if (input.module === "GROCERY" && input.packageId) {
    const pkg = await prisma.groceryPackage.findUnique({ where: { id: input.packageId } });
    if (!pkg || !pkg.active) throw new Error("Kifurushi hakipatikani au hakiko hai");
    const packageItems = parsePackageItems(pkg.items);
    if (!packageItems.length) throw new Error("Kifurushi hakina bidhaa");

    const lineItems = await Promise.all(
      packageItems.map(async (it) => {
        const base = await resolveLineItem(it);
        const pricing = computePackageLinePricing(base.price, it.quantity, pkg.discountPercent);
        return { ...base, price: pricing.price };
      })
    );

    return {
      lineItems,
      package: {
        id: pkg.id,
        orderCutoffHours: pkg.orderCutoffHours,
        freeDelivery: pkg.freeDelivery,
      },
    };
  }

  const items = input.items ?? [];
  if (items.length === 0) throw new Error("Oda lazima iwe na bidhaa angalau moja");
  const lineItems = await Promise.all(items.map((item) => resolveLineItem(item)));
  return { lineItems, package: null };
}

export function resolveOrderScheduledFor(input: {
  module: BusinessModule;
  scheduledFor?: string;
  package?: ResolvedOrderPackage | null;
  packageOrderCutoffHours?: number;
  isEmergency?: boolean;
}): Date | undefined {
  if (!input.scheduledFor) return undefined;
  if (input.module === "GROCERY" && input.isEmergency) {
    // Emergency: customer needs the goods TODAY — day/cutoff rules do not apply.
    const deliveryAt = new Date(input.scheduledFor);
    if (Number.isNaN(deliveryAt.getTime())) {
      throw new Error("Tarehe ya utoaji si sahihi");
    }
    return deliveryAt;
  }
  if (input.module === "GROCERY") {
    const cutoffHours =
      input.package?.orderCutoffHours ?? input.packageOrderCutoffHours ?? 48;
    return validateGroceryScheduledFor(input.scheduledFor, cutoffHours);
  }
  return new Date(input.scheduledFor);
}

async function buildCheckoutPayload(args: CreateOrderArgs): Promise<CheckoutIntentPayload> {
  const input = createOrderSchema.parse(args);

  if (input.module === "RESTAURANT" && input.mealSlot) {
    await assertMealSlotOpen(input.mealSlot);
  }

  const { lineItems, package: pkg } = await resolveOrderLines(input);
  const subtotal = lineItems.reduce((sum, it) => sum + it.price * it.quantity, 0);
  const quote = await computeDeliveryQuote({
    module: input.module,
    address: input.address,
    subtotal,
  });

  // Emergency grocery orders charge the admin-editable flat fee and skip the
  // normal delivery-day/cutoff rules — the customer needs the goods today.
  const isEmergency = Boolean(input.isEmergency) && input.module === "GROCERY";
  const emergencyFee = isEmergency
    ? (await getPlatformSettings()).emergencyDeliveryFee
    : undefined;

  // Validate the chosen delivery day early (package orders may use a custom cutoff).
  resolveOrderScheduledFor({
    module: input.module,
    scheduledFor: input.scheduledFor,
    package: pkg,
    isEmergency,
  });

  const giftToName = input.giftToName?.trim() || undefined;
  const giftToPhone = input.giftToPhone?.trim() || undefined;

  return {
    userId: input.userId,
    module: input.module,
    channel: input.channel ?? "WEB",
    address: input.address,
    note: input.note,
    giftToName,
    giftToPhone,
    packageId: input.packageId,
    packageOrderCutoffHours: pkg?.orderCutoffHours,
    mealSlot: input.mealSlot,
    subscriptionId: input.subscriptionId,
    scheduledFor: input.scheduledFor,
    lineItems,
    subtotal: quote.subtotal,
    deliveryFee: quote.deliveryFee,
    deliveryZoneId: quote.zoneId,
    isEmergency,
    emergencyFee,
  };
}

function intentExpiresAt() {
  const expires = new Date();
  expires.setHours(expires.getHours() + CHECKOUT_INTENT_TTL_HOURS);
  return expires;
}

function assertIntentUsable(intent: { consumedAt: Date | null; expiresAt: Date }) {
  if (intent.consumedAt) throw new Error("Checkout hii tayari imetumika");
  if (intent.expiresAt <= new Date()) {
    throw new Error("Muda wa malipo umepita. Tengeneza oda mpya.");
  }
}

async function assertPaymentReferenceAvailable(
  tx: Prisma.TransactionClient,
  reference: string,
  userId: string,
  userLocale?: string | null
) {
  if (reference === "MANUAL") return;

  const duplicate = await tx.payment.findFirst({
    where: {
      status: { in: ["AWAITING_CONFIRMATION", "PAID", "REFUNDED"] },
      reference: { equals: reference, mode: "insensitive" },
    },
    select: { userId: true },
  });

  if (duplicate) {
    const locale = userLocale === "en" ? "en" : "sw";
    throw new Error(paymentReferenceDuplicateMessage(duplicate.userId === userId, locale));
  }
}

/** Stage checkout — no Order row until customer submits payment reference. */
export async function createCheckoutIntent(args: CreateOrderArgs) {
  const payload = await buildCheckoutPayload(args);
  const total = payload.subtotal + payload.deliveryFee + (payload.emergencyFee ?? 0);

  return prisma.checkoutIntent.create({
    data: {
      userId: payload.userId,
      module: payload.module,
      channel: payload.channel,
      total,
      payload,
      paymentToken: genOrderRef(),
      expiresAt: intentExpiresAt(),
    },
  });
}

export async function getCheckoutIntent(intentId: string) {
  return prisma.checkoutIntent.findUnique({
    where: { id: intentId },
    include: { user: { select: { id: true, name: true, phone: true, email: true, locale: true } } },
  });
}

export type GatewayPaymentInfo = {
  provider: "SNIPPE";
  providerReference: string;
  payerPhone: string;
};

/**
 * Create Order + Payment when payment is confirmed.
 * - Manual flow: customer submits an M-Pesa / Lipa Namba proof reference.
 * - Gateway flow: `gateway` carries the trusted provider reference (e.g. Snippe UUID).
 */
export async function fulfillCheckoutIntent(
  intentId: string,
  customerReference: string,
  gateway?: GatewayPaymentInfo
) {
  const normalized = gateway
    ? gateway.providerReference.trim()
    : normalizePaymentProofReference(customerReference);

  const result = await prisma.$transaction(async (tx) => {
    const intent = await tx.checkoutIntent.findUnique({
      where: { id: intentId },
      include: { user: { select: { locale: true } } },
    });
    if (!intent) throw new Error("Checkout haipatikani");
    if (!normalized) {
      const locale = intent.user?.locale === "en" ? "en" : "sw";
      throw new Error(paymentReferenceInvalidMessage(locale));
    }
    assertIntentUsable(intent);

    const payload = intent.payload as CheckoutIntentPayload;

    if (gateway) {
      // Idempotency: a retried webhook may arrive after the order was created.
      const alreadyPaid = await tx.payment.findUnique({
        where: { providerReference: gateway.providerReference },
        include: { order: { include: { items: true } } },
      });
      if (alreadyPaid?.order) {
        return { order: alreadyPaid.order, payment: alreadyPaid, mealSlot: payload.mealSlot };
      }
    } else {
      await assertPaymentReferenceAvailable(tx, normalized, intent.userId, intent.user?.locale);
    }

    const scheduledFor = resolveOrderScheduledFor({
      module: payload.module,
      scheduledFor: payload.scheduledFor,
      packageOrderCutoffHours: payload.packageOrderCutoffHours,
      isEmergency: payload.isEmergency,
    });

    const order = await tx.order.create({
      data: {
        userId: payload.userId,
        module: payload.module,
        orderType:
          payload.module === "GROCERY"
            ? payload.subscriptionId
              ? "SUBSCRIPTION"
              : "ON_DEMAND"
            : null,
        channel: payload.channel,
        subtotal: payload.subtotal,
        deliveryFee: payload.deliveryFee,
        total: intent.total,
        deliveryZoneId: payload.deliveryZoneId ?? null,
        address: payload.address,
        note: payload.note,
        giftToName: payload.giftToName ?? null,
        giftToPhone: payload.giftToPhone ?? null,
        isEmergency: payload.isEmergency ?? false,
        emergencyFee: payload.emergencyFee ?? null,
        mealSlot: payload.mealSlot,
        subscriptionId: payload.subscriptionId,
        scheduledFor,
        paymentTiming: "PAY_NOW",
        submittedAt: new Date(),
        items: { create: payload.lineItems },
      },
      include: { items: true },
    });

    let payment;
    try {
      payment = await tx.payment.create({
        data: {
          orderId: order.id,
          userId: intent.userId,
          amount: intent.total,
          method: gateway ? "SNIPPE" : "MANUAL_LIPA_NAMBA",
          status: "AWAITING_CONFIRMATION",
          reference: normalized,
          ...(gateway
            ? {
                provider: gateway.provider,
                providerReference: gateway.providerReference,
                payerPhone: gateway.payerPhone,
              }
            : {}),
        },
      });
    } catch (err) {
      if (
        err instanceof Error &&
        (err.message.includes("Payment_proof_reference_unique") ||
          err.message.includes("Payment_providerReference_key") ||
          err.message.includes("unique constraint"))
      ) {
        if (gateway) {
          const existing = await tx.payment.findUnique({
            where: { providerReference: gateway.providerReference },
            include: { order: { include: { items: true } } },
          });
          if (existing?.order) {
            return { order: existing.order, payment: existing, mealSlot: payload.mealSlot };
          }
        }
        const locale = intent.user?.locale === "en" ? "en" : "sw";
        throw new Error(paymentReferenceDuplicateMessage(false, locale));
      }
      throw err;
    }

    await tx.checkoutIntent.update({
      where: { id: intent.id },
      data: { consumedAt: new Date(), orderId: order.id },
    });

    return { order, payment, mealSlot: payload.mealSlot };
  });

  if (result.order.module === "RESTAURANT" && result.mealSlot) {
    await enqueueKitchen(result.order.id, result.mealSlot);
  }

  return { order: result.order, payment: result.payment };
}
