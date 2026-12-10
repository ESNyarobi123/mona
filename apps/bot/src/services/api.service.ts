const API_BASE_URL = process.env.API_BASE_URL ?? "http://localhost:3000/api";

type ApiResponse<T> = { success: boolean; data?: T; error?: string };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE_URL}${path}`, {
    headers: {
      "Content-Type": "application/json",
      "x-monana-channel": "WHATSAPP",
      "x-monana-bot-secret": process.env.BOT_SHARED_SECRET ?? "",
    },
    ...init,
  });
  const json = (await res.json().catch(() => ({}))) as ApiResponse<T>;
  if (!res.ok || !json.success) {
    throw new Error(json.error ?? `API ${path} failed (${res.status})`);
  }
  return json.data as T;
}

export type GroceryProduct = { id: string; name: string; price: string; unit?: string };
export type MenuItem = { id: string; name: string; price: string; mealSlots: string[]; unit?: string };
export type User = { id: string; name: string | null; phone: string; locale?: string };
export type BusinessModule = "RESTAURANT" | "GROCERY";
export type Subscription = {
  id: string;
  status: string;
  frequency: string;
  nextRunAt: string | null;
  package: { name: string; price: string };
};

export type BotMenuResponse = {
  locale: "en" | "sw";
  welcome: string;
  actionByKey: Record<string, string>;
  messages: Record<string, string>;
};

export type MembershipSetup = {
  plans: { id: "WEEKLY" | "MONTHLY"; title: string; label: string; discountPercent: number; freeDelivery: boolean }[];
  products: GroceryProduct[];
  deliveryDays?: {
    weekly: { date: string; dayOfWeek: number; label: string; deliveryAt: string; weekLabel: string }[];
    monthly: { hint: string; recurring: { value: number; label: string }[] };
  };
};

export type GroceryHome = {
  packages: {
    id: string;
    name: string;
    price: number;
    kind: string;
    frequency: string;
    kindLabel: string;
  }[];
  subscription: {
    id: string;
    status: string;
    frequency: string;
    packageName: string;
    nextRunAt: string | null;
    address: string;
  } | null;
  pendingPayment: {
    orderId?: string;
    intentId?: string;
    paymentId?: string;
    amount: string;
    expired?: boolean;
  } | null;
  canEnroll: boolean;
};

export const api = {
  register: (phone: string, name: string, password?: string) =>
    request<{ user: User; token: string }>("/auth/register", {
      method: "POST",
      body: JSON.stringify({ phone, name, password }),
    }),

  whatsappLogin: (phone: string) =>
    request<{ user: User; token: string }>("/auth/whatsapp", {
      method: "POST",
      body: JSON.stringify({ phone }),
    }),

  updateLocale: (userId: string, locale: "en" | "sw") =>
    request<{ user: { id: string; locale: string } }>("/auth/locale", {
      method: "PATCH",
      body: JSON.stringify({ userId, locale }),
    }),

  getBotMenu: (locale: "en" | "sw" = "en") =>
    request<BotMenuResponse>(`/bot/menu?locale=${locale}`),

  getOnDemandCatalog: () =>
    request<{
      products: GroceryProduct[];
      deliverySlots: { date: string; dayOfWeek: number; label: string; deliveryAt: string; weekLabel: string }[];
    }>("/grocery/store/on-demand"),

  getGroceryHome: (userId: string, locale: "en" | "sw" = "en") =>
    request<GroceryHome>(`/grocery/store/home?userId=${userId}&locale=${locale}`),

    enrollPackage: (body: {
    userId: string;
    packageId: string;
    address: string;
    preferredDayOfWeek?: number;
    preferredDayOfMonth?: number;
    scheduledDeliveryDate?: string;
    startNow?: boolean;
  }) =>
    request<{
      subscription: { id: string; status: string };
      checkoutIntentId?: string;
      firstOrder: { id: string; total: string } | null;
      firstPayment: { id: string } | null;
      pricing?: { total: number; discountPercent: number; discountAmount: number; freeDelivery: boolean };
    }>("/grocery/subscriptions", {
      method: "POST",
      body: JSON.stringify({ ...body, channel: "WHATSAPP", startNow: body.startNow ?? true }),
    }),

  getMembershipSetup: (locale: "en" | "sw" = "en") =>
    request<MembershipSetup>(`/grocery/store/membership?locale=${locale}`),

  enrollMembership: (body: {
    userId: string;
    plan: "WEEKLY" | "MONTHLY";
    address: string;
    preferredDayOfWeek?: number;
    preferredDayOfMonth?: number;
    scheduledDeliveryDate?: string;
    defaultBasket: { productId: string; quantity: number }[];
    startNow?: boolean;
  }) =>
    request<{
      subscription: { id: string; status: string };
      checkoutIntentId?: string;
      firstOrder: { id: string; total: string; orderType?: string } | null;
      firstPayment: { id: string } | null;
      pricing?: { total: number; discountPercent: number; discountAmount: number; freeDelivery: boolean };
      deliverySchedule?: string;
      message?: string;
    }>("/grocery/store/membership", {
      method: "POST",
      body: JSON.stringify({ ...body, channel: "WHATSAPP", startNow: body.startNow ?? true }),
    }),

  listUserSubscriptions: (userId: string) =>
    request<Subscription[]>(`/grocery/subscriptions?userId=${userId}`),

  pauseSubscription: (id: string, weeks: number) =>
    request<unknown>(`/grocery/subscriptions/${id}/pause`, {
      method: "POST",
      body: JSON.stringify({ weeks }),
    }),

  pauseRestaurantMembership: (id: string, weeks = 1) =>
    request<unknown>(`/restaurant/membership/${id}/pause`, {
      method: "POST",
      body: JSON.stringify({ weeks }),
    }),

  cancelRestaurantMembership: (id: string) =>
    request<unknown>(`/restaurant/membership/${id}/cancel`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  resumeSubscriptionPayment: (id: string) =>
    request<{ status: "ready"; payId: string; kind: "ORDER" | "CHECKOUT_INTENT"; amount: string }>(
      `/grocery/subscriptions/${id}/resume-payment`,
      { method: "POST", body: JSON.stringify({}) }
    ),

  cancelPendingSubscription: (id: string) =>
    request<unknown>(`/grocery/subscriptions/${id}/cancel-pending`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  updateSubscriptionBasket: (id: string, items: { productId: string; quantity: number }[]) =>
    request<unknown>(`/grocery/subscriptions/${id}/basket`, {
      method: "PATCH",
      body: JSON.stringify({ items }),
    }),

  getSubscriptionUpcoming: (id: string) =>
    request<{
      canEditBasket: boolean;
      cutoffAt: string | null;
      nextRunAt: string | null;
    }>(`/grocery/subscriptions/${id}/upcoming`),

  listRestaurantMenu: (slot: "BREAKFAST" | "LUNCH" | "DINNER") =>
    request<MenuItem[]>(`/restaurant/menu?slot=${slot}`),

  listSlots: (locale: "en" | "sw" = "en") =>
    request<{
      slots: Array<{
        slot: string;
        label: string;
        emoji: string;
        hours: string;
        orderWindow: string;
        deliversFor: string;
        status: "OPEN" | "CLOSED";
        opensAtTime: string | null;
      }>;
      allClosed: boolean;
      nextOpen: {
        slot: string;
        label: string;
        emoji: string;
        orderWindow: string;
        deliversFor: string;
        opensAtTime: string;
        opensInMinutes: number;
      } | null;
      timeDisplay: string;
    }>(`/restaurant/slots?locale=${locale}`),

  createSpecialOrder: (body: {
    userId: string;
    dishName: string;
    specialRequirements?: string;
    requestedFor: string;
    address?: string;
  }) =>
    request<{
      id: string;
      status: string;
      dishName: string;
      requestedFor: string;
    }>("/restaurant/social-orders", {
      method: "POST",
      body: JSON.stringify({ ...body, channel: "WHATSAPP" }),
    }),

  createOrder: (body: {
    userId: string;
    module: BusinessModule;
    items: { productId?: string; menuItemId?: string; quantity: number }[];
    address?: string;
    note?: string;
    mealSlot?: "BREAKFAST" | "LUNCH" | "DINNER";
    scheduledFor?: string;
    paymentTiming?: "PAY_NOW" | "PAY_ON_DELIVERY";
  }) =>
    request<{
      id: string;
      kind?: "CHECKOUT_INTENT" | "ORDER";
      total: string | number;
      paymentTiming?: string;
    }>("/orders", {
      method: "POST",
      body: JSON.stringify({ ...body, channel: "WHATSAPP" }),
    }),

  quoteDelivery: (body: {
    module: BusinessModule;
    address?: string;
    items: { productId?: string; menuItemId?: string; quantity: number }[];
  }) =>
    request<{
      subtotal: number;
      deliveryFee: number;
      total: number;
      freeDelivery: boolean;
      amountToFreeDelivery: number | null;
    }>("/delivery/quote", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  getUserOrders: (userId: string) =>
    request<
      Array<{
        id: string;
        module: string;
        status: string;
        total: string;
        orderType?: string | null;
        paymentTiming?: string;
        submittedAt?: string | null;
        payment?: { status: string } | null;
      }>
    >(`/orders?userId=${userId}`),

  createPayment: (
    body: { orderId?: string; intentId?: string; phone?: string },
    locale: "en" | "sw" = "en"
  ) =>
    request<{
      kind?: "CHECKOUT_INTENT" | "ORDER";
      provider?: "SNIPPE" | "MANUAL";
      intentId?: string;
      payment: { id: string; amount: string; reference: string };
      instructions?: {
        lipaNamba: string;
        name: string;
        amount: string;
        reference: string;
        steps: string;
        qrPayload?: string;
      };
      qrDataUrl?: string;
      push?: { phone: string };
    }>(`/payments?locale=${locale}`, { method: "POST", body: JSON.stringify(body) }),

  getPaymentStatus: (body: { paymentId?: string; intentId?: string }) => {
    const params = new URLSearchParams();
    if (body.paymentId) params.set("paymentId", body.paymentId);
    if (body.intentId) params.set("intentId", body.intentId);
    return request<{ status: "PENDING" | "PAID" | "FAILED"; orderId?: string | null }>(
      `/payments/status?${params.toString()}`
    );
  },

  submitPayment: (body: { paymentId?: string; intentId?: string; reference: string }) =>
    request<{ orderId: string }>("/payments/submit", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  getRestaurantMembershipSetup: (locale: "en" | "sw" = "en") =>
    request<{
      slots: { slot: string; label: string; emoji: string }[];
      hint: string;
    }>(`/restaurant/store/membership?locale=${locale}`),

  getRestaurantMembership: (userId: string) =>
    request<
      Array<{
        id: string;
        status: string;
        mealSlots: ("BREAKFAST" | "LUNCH" | "DINNER")[];
        address: string | null;
      }>
    >(`/restaurant/store/membership?userId=${userId}`),

  enrollRestaurantMembership: (body: {
    userId: string;
    mealSlots: ("BREAKFAST" | "LUNCH" | "DINNER")[];
    address?: string;
  }) =>
    request<{ id: string; mealSlots: string[]; status: string }>("/restaurant/store/membership", {
      method: "POST",
      body: JSON.stringify({ ...body, channel: "WHATSAPP" }),
    }),
};
