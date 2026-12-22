import type { BusinessModule } from "./api.service";
import { deleteBotSession, fetchBotSessions, persistBotSession } from "./session-store";

export type AppLocale = "en" | "sw";

export type State =
  | "IDLE"
  | "REGISTER_NAME"
  | "MENU"
  | "CHOOSING_SLOT"
  | "CHOOSING"
  | "CHOOSING_MEMBERSHIP_PLAN"
  | "CHOOSING_MEMBERSHIP_DAY"
  | "ASK_GROCERY_DELIVERY"
  | "ASK_ADDRESS"
  | "ASK_EXTRA_DETAILS"
  | "ASK_PAYMENT_TIMING"
  | "ASK_SUB_ADDRESS"
  | "CHOOSING_PAY_ORDER"
  | "CHOOSING_PAY_PHONE"
  | "ASK_PAY_PHONE"
  | "AWAIT_PAYMENT"
  | "ASK_PAYMENT_REFERENCE"
  | "CHOOSING_RESTAURANT_HUB"
  | "ASK_SPECIAL_ORDER_DISH"
  | "ASK_SPECIAL_ORDER_REQUIREMENTS"
  | "ASK_SPECIAL_ORDER_TIME"
  | "ASK_SPECIAL_ORDER_ADDRESS"
  | "CHOOSING_RESTAURANT_MEMBERSHIP_SLOTS"
  | "ASK_RESTAURANT_MEMBERSHIP_ADDRESS"
  | "MANAGING_RESTAURANT_MEMBERSHIP"
  | "CHOOSING_LANGUAGE"
  | "CHOOSING_GROCERY"
  | "MANAGING_SUBSCRIPTION"
  | "CHOOSING_SUBSCRIBE"
  | "CHOOSING_PACKAGE"
  | "CHOOSING_PACKAGE_DAY"
  | "ASK_PACKAGE_ADDRESS";

export type CartLine = {
  productId?: string;
  menuItemId?: string;
  name: string;
  price: number;
  quantity: number;
  unit?: string;
};

export type BotMenuCache = {
  welcome: string;
  actionByKey: Record<string, string>;
  messages: Record<string, string>;
};

export type SessionData = {
  locale: AppLocale;
  token?: string;
  userName?: string;
  userId?: string;
  module?: BusinessModule;
  mealSlot?: "BREAKFAST" | "LUNCH" | "DINNER";
  groceryProducts?: { id: string; name: string; price: string; unit?: string; inStock?: boolean }[];
  menuItems?: { id: string; name: string; price: string; unit?: string }[];
  /** Full (unfiltered) lists kept while a name search narrows the shown list. */
  allGroceryProducts?: { id: string; name: string; price: string; unit?: string; inStock?: boolean }[];
  allMenuItems?: { id: string; name: string; price: string; unit?: string }[];
  /** Active product-search text in CHOOSING (cleared when the list is restored). */
  searchQuery?: string;
  cart: CartLine[];
  membershipPlan?: "WEEKLY" | "MONTHLY";
  membershipMode?: boolean;
  preferredDayOfWeek?: number;
  preferredDayOfMonth?: number;
  scheduledDeliveryDate?: string;
  scheduledFor?: string;
  address?: string;
  note?: string;
  deliverySlots?: { date: string; dayOfWeek: number; label: string; deliveryAt: string; weekLabel: string }[];
  activeSubscriptionId?: string;
  orderId?: string;
  intentId?: string;
  paymentId?: string;
  /** SNIPPE = USSD push (no reference to type); MANUAL = Lipa Namba + proof ref */
  paymentProvider?: "SNIPPE" | "MANUAL";
  payAmount?: number;
  payerPhone?: string;
  /** Heading shown when the payment request was started (restored after restarts). */
  payHeading?: string;
  payOrders?: { id: string; total: string; status: string }[];
  botMenu?: BotMenuCache;
  groceryPackages?: {
    id: string;
    name: string;
    price: number;
    kind: string;
    frequency: string;
    kindLabel: string;
  }[];
  selectedPackageId?: string;
  selectedPackageKind?: string;
  pendingSubOrderId?: string;
  selectedMealSlots?: ("BREAKFAST" | "LUNCH" | "DINNER")[];
  restaurantMembershipId?: string;
  specialOrderDishName?: string;
  specialOrderRequirements?: string;
  specialOrderRequestedFor?: string;
};

export type Session = { state: State; data: SessionData };

const sessions = new Map<string, Session>();

/** Serialize persistence per phone so concurrent mutations cannot persist out of order. */
const persistQueues = new Map<string, Promise<unknown>>();

function enqueuePersist(phone: string, task: () => Promise<void>): void {
  const prev = persistQueues.get(phone) ?? Promise.resolve();
  // Recover from a previous failure so one transient error never blocks later writes.
  const next = prev.catch(() => undefined).then(task);
  persistQueues.set(phone, next);
  next.catch((err: unknown) => {
    console.warn(
      "[bot] session persist failed (in-memory session keeps working):",
      err instanceof Error ? err.message : err
    );
  });
}

/** Strip `undefined` values so the payload is valid JSON for the Prisma Json column. */
function toStorable(data: SessionData): SessionData {
  return JSON.parse(JSON.stringify(data)) as SessionData;
}

export function getSession(phone: string): Session {
  return sessions.get(phone) ?? { state: "IDLE", data: { cart: [], locale: "en" } };
}

export function patchSession(phone: string, state: State, data: Partial<SessionData> = {}): Session {
  const current = getSession(phone);
  const next: Session = { state, data: { ...current.data, ...data } };
  sessions.set(phone, next);
  enqueuePersist(phone, () => persistBotSession(phone, next.state, toStorable(next.data)));
  return next;
}

export function clearSession(phone: string): void {
  sessions.delete(phone);
  enqueuePersist(phone, () => deleteBotSession(phone));
}

/** Restore sessions persisted before the last restart into the hot Map. */
export async function restorePersistedSessions(): Promise<number> {
  const rows = await fetchBotSessions();
  for (const row of rows) {
    if (!row?.phone) continue;
    const raw = (row.data ?? {}) as Partial<SessionData>;
    sessions.set(row.phone, {
      state: (row.state as State) ?? "IDLE",
      data: {
        ...raw,
        locale: raw.locale ?? "en",
        cart: Array.isArray(raw.cart) ? raw.cart : [],
      },
    });
  }
  return rows.length;
}

export function sessionLocale(phone: string): AppLocale {
  return getSession(phone).data.locale ?? "en";
}
