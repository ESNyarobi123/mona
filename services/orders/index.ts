import { prisma, type BusinessModule, type OrderStatus, type MealSlot, type GroceryOrderType } from "@monana/db";
import { createOrderSchema } from "@monana/types";
import { computeDeliveryQuote } from "@monana/settings";
import { paginatedResult, type PaginationParams, orderFulfillmentBlockedReason } from "@monana/utils";
import { assertMealSlotOpen } from "../restaurant/meal-slots";
import { enqueueKitchen } from "../restaurant/kitchen-queue";
import {
  resolveOrderLines,
  resolveOrderScheduledFor,
  type CreateOrderArgs,
  type ResolvedOrderPackage,
} from "./checkout-intent";

export type { CreateOrderArgs } from "./checkout-intent";
export { resolveOrderLines, resolveOrderScheduledFor } from "./checkout-intent";

const STATUS_FLOW_GROCERY: Record<OrderStatus, OrderStatus[]> = {
  PENDING: ["CONFIRMED", "CANCELLED"],
  CONFIRMED: ["PREPARING", "CANCELLED"],
  PREPARING: ["ON_THE_WAY", "CANCELLED"],
  ON_THE_WAY: ["DELIVERED", "CANCELLED"],
  DELIVERED: [],
  CANCELLED: [],
};

/** Restaurant + Catering: prep → on the way → delivered. */
const STATUS_FLOW_RESTAURANT: Record<OrderStatus, OrderStatus[]> = {
  PENDING: ["CONFIRMED", "CANCELLED"],
  CONFIRMED: ["PREPARING", "CANCELLED"],
  PREPARING: ["ON_THE_WAY", "CANCELLED"],
  ON_THE_WAY: ["DELIVERED", "CANCELLED"],
  DELIVERED: [],
  CANCELLED: [],
};

function statusFlow(module: BusinessModule): Record<OrderStatus, OrderStatus[]> {
  if (module === "GROCERY") return STATUS_FLOW_GROCERY;
  return STATUS_FLOW_RESTAURANT;
}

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

export async function quoteOrderDelivery(args: {
  module: BusinessModule;
  address?: string;
  items?: { productId?: string; menuItemId?: string; quantity: number }[];
  packageId?: string;
  forceFreeDelivery?: boolean;
}) {
  const { lineItems } = await resolveOrderLines(args);
  const subtotal = lineItems.reduce((sum, it) => sum + it.price * it.quantity, 0);
  return computeDeliveryQuote({
    module: args.module,
    address: args.address,
    subtotal,
    forceFreeDelivery: args.forceFreeDelivery,
  });
}

export async function createOrder(args: CreateOrderArgs) {
  const input = createOrderSchema.parse(args);

  if (input.module === "RESTAURANT" && input.mealSlot) {
    await assertMealSlotOpen(input.mealSlot);
  }

  const { lineItems, package: pkg }: { lineItems: Awaited<ReturnType<typeof resolveOrderLines>>["lineItems"]; package: ResolvedOrderPackage | null } =
    await resolveOrderLines(input);
  const subtotal = lineItems.reduce((sum, it) => sum + it.price * it.quantity, 0);
  const quote = await computeDeliveryQuote({
    module: input.module,
    address: input.address,
    subtotal,
  });

  const scheduledFor = resolveOrderScheduledFor({
    module: input.module,
    scheduledFor: input.scheduledFor,
    package: pkg,
  });

  const giftToName = input.giftToName?.trim() || null;
  const giftToPhone = input.giftToPhone?.trim() || null;

  const order = await prisma.order.create({
    data: {
      userId: input.userId,
      module: input.module,
      orderType: input.module === "GROCERY" ? (input.subscriptionId ? "SUBSCRIPTION" : "ON_DEMAND") : null,
      channel: input.channel,
      subtotal: quote.subtotal,
      deliveryFee: quote.deliveryFee,
      total: quote.total,
      deliveryZoneId: quote.zoneId,
      address: input.address,
      note: input.note,
      giftToName,
      giftToPhone,
      mealSlot: input.mealSlot,
      subscriptionId: input.subscriptionId,
      scheduledFor,
      paymentTiming: input.paymentTiming ?? "PAY_NOW",
      submittedAt: input.paymentTiming === "PAY_ON_DELIVERY" ? null : new Date(),
      items: { create: lineItems },
    },
    include: { items: true, user: { select: { id: true, name: true, phone: true } } },
  });

  if (
    input.module === "RESTAURANT" &&
    input.mealSlot &&
    input.paymentTiming !== "PAY_ON_DELIVERY"
  ) {
    await enqueueKitchen(order.id, input.mealSlot);
  }

  return order;
}

async function assertPayOnDeliveryPending(orderId: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) throw new Error("Oda haipatikani");
  if (order.paymentTiming !== "PAY_ON_DELIVERY") {
    throw new Error("Oda hii si ya kulipia ukifika");
  }
  if (order.submittedAt) throw new Error("Ombi hili tayari limeidhinishwa");
  if (order.payOnDeliveryRejectedAt) throw new Error("Ombi hili tayari limekataliwa");
  if (order.status === "CANCELLED") throw new Error("Ombi hili limekataliwa");
  return order;
}

/** Admin approves pay-on-delivery request — order enters the normal flow. */
export async function approvePayOnDeliveryRequest(orderId: string) {
  const order = await assertPayOnDeliveryPending(orderId);
  const updated = await prisma.order.update({
    where: { id: orderId },
    data: { submittedAt: new Date(), status: "CONFIRMED" },
    include: {
      items: true,
      user: { select: { id: true, name: true, phone: true } },
    },
  });

  if (updated.module === "RESTAURANT" && updated.mealSlot) {
    const queued = await prisma.kitchenQueue.findUnique({ where: { orderId } });
    if (!queued) {
      await enqueueKitchen(orderId, updated.mealSlot);
    }
  }

  return updated;
}

/** Admin rejects pay-on-delivery request — customer may pay now or cancel (not POD again). */
export async function rejectPayOnDeliveryRequest(orderId: string) {
  await assertPayOnDeliveryPending(orderId);
  return prisma.order.update({
    where: { id: orderId },
    data: {
      paymentTiming: "PAY_NOW",
      payOnDeliveryRejectedAt: new Date(),
    },
  });
}

/** Customer cancels an order after pay-on-delivery was rejected by admin. */
export async function customerCancelRejectedPayOnDelivery(orderId: string, userId: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { payment: { select: { status: true } } },
  });
  if (!order) throw new Error("Oda haipatikani");
  if (order.userId !== userId) throw new Error("Huna ruhusa");
  if (order.status === "CANCELLED") throw new Error("Oda hii tayari imefutwa");
  if (!order.payOnDeliveryRejectedAt) {
    throw new Error("Huwezi kufuta oda hii");
  }
  if (order.payment?.status === "PAID" || order.payment?.status === "AWAITING_CONFIRMATION") {
    throw new Error("Oda hii tayari ina malipo");
  }

  return prisma.order.update({
    where: { id: orderId },
    data: { status: "CANCELLED" },
  });
}

export async function updateOrderStatus(orderId: string, status: OrderStatus) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { payment: { select: { status: true } } },
  });
  if (!order) throw new Error("Oda haipatikani");

  if (status !== "CANCELLED") {
    const blocked = orderFulfillmentBlockedReason(
      {
        status: order.status,
        paymentTiming: order.paymentTiming,
        submittedAt: order.submittedAt,
        payment: order.payment,
      },
      "sw"
    );
    if (blocked) throw new Error(blocked);
  }

  const flow = statusFlow(order.module);
  const allowed = flow[order.status];
  if (!allowed.includes(status)) {
    throw new Error(`Hairuhusiwi kubadilisha kutoka ${order.status} kwenda ${status} (${order.module})`);
  }

  return prisma.order.update({ where: { id: orderId }, data: { status } });
}

export function getAllowedNextStatuses(module: BusinessModule, current: OrderStatus): OrderStatus[] {
  return statusFlow(module)[current] ?? [];
}

export async function getOrderById(orderId: string) {
  return prisma.order.findUnique({
    where: { id: orderId },
    include: {
      items: { include: { product: true, menuItem: true } },
      payment: true,
      user: { select: { id: true, name: true, phone: true, email: true } },
      kitchenQueue: true,
      subscription: { include: { package: true } },
    },
  });
}

export async function getUserOrders(
  userId: string,
  module?: BusinessModule,
  params?: PaginationParams & { orderType?: GroceryOrderType }
) {
  const where = {
    userId,
    ...(module ? { module } : {}),
    ...(params?.orderType ? { orderType: params.orderType } : {}),
  };
  if (!params?.page && !params?.limit) {
    return prisma.order.findMany({
      where,
      include: {
        items: true,
        payment: true,
        kitchenQueue: true,
        subscription: { include: { package: true } },
      },
      orderBy: { createdAt: "desc" },
    });
  }
  const page = Math.max(1, params.page ?? 1);
  const limit = Math.min(100, Math.max(1, params.limit ?? 20));
  const skip = (page - 1) * limit;
  const [items, total] = await Promise.all([
    prisma.order.findMany({
      where,
      skip,
      take: limit,
      include: {
        items: true,
        payment: true,
        kitchenQueue: true,
        subscription: { include: { package: true } },
      },
      orderBy: { createdAt: "desc" },
    }),
    prisma.order.count({ where }),
  ]);
  return paginatedResult(items, total, page, limit);
}

export async function listOrders(
  filters: {
    status?: OrderStatus;
    module?: BusinessModule;
    orderType?: GroceryOrderType;
    q?: string;
    isEmergency?: boolean;
  },
  params?: PaginationParams
) {
  const clauses: Record<string, unknown>[] = [];
  if (filters.status) clauses.push({ status: filters.status });
  if (filters.module) clauses.push({ module: filters.module });
  if (filters.orderType) clauses.push({ orderType: filters.orderType });
  if (filters.isEmergency !== undefined) clauses.push({ isEmergency: filters.isEmergency });

  const term = filters.q?.trim();
  if (term) {
    clauses.push({
      OR: [
        { id: { contains: term, mode: "insensitive" } },
        { address: { contains: term, mode: "insensitive" } },
        { user: { phone: { contains: term } } },
        { user: { name: { contains: term, mode: "insensitive" } } },
        { items: { some: { name: { contains: term, mode: "insensitive" } } } },
      ],
    });
  }

  const where = clauses.length ? { AND: clauses } : {};
  const include = {
    items: true,
    payment: true,
    user: { select: { id: true, name: true, phone: true } },
    kitchenQueue: true,
    subscription: { include: { package: true } },
    deliveryZone: true,
  };

  if (!params?.page && !params?.limit) {
    return prisma.order.findMany({ where, include, orderBy: { createdAt: "desc" } });
  }

  const page = Math.max(1, params.page ?? 1);
  const limit = Math.min(100, Math.max(1, params.limit ?? 20));
  const skip = (page - 1) * limit;
  const [items, total] = await Promise.all([
    prisma.order.findMany({ where, skip, take: limit, include, orderBy: { createdAt: "desc" } }),
    prisma.order.count({ where }),
  ]);
  return paginatedResult(items, total, page, limit);
}

export {
  createCheckoutIntent,
  fulfillCheckoutIntent,
  getCheckoutIntent,
  type CheckoutIntentPayload,
} from "./checkout-intent";
