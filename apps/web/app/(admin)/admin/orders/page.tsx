"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { apiGet, apiPatch, normalizeApiList } from "../../../../lib/admin-api";
import { formatMoney } from "../../../../lib/format";
import { orderRef, paymentMethodLabel, userInitials } from "../../../../lib/admin-dashboard";
import { orderStatusLabel } from "../../../../lib/customer-i18n";
import { paymentStatusLabel } from "../../../../lib/admin-i18n";
import type { AdminMessageKey } from "../../../../lib/admin-i18n";
import { StatusBadge } from "../../../../components/admin/StatusBadge";
import { AdminPageHeader } from "../../../../components/admin/AdminPageHeader";
import { AdminPanel } from "../../../../components/admin/dashboard/AdminPanel";
import { AdminKpiCard } from "../../../../components/admin/dashboard/AdminKpiCard";
import { AdminUserCell } from "../../../../components/admin/dashboard/AdminUserCell";
import { AdminOrderTimeline } from "../../../../components/admin/dashboard/AdminOrderTimeline";
import { AdminLoading } from "../../../../components/admin/dashboard/AdminLoading";
import { useAdminLocale } from "../../../../components/admin/AdminLocaleProvider";
import {
  frequencyLabel,
  isPayOnDeliveryRejected,
  needsPayOnDeliveryApproval,
  orderFulfillmentBlockedReason,
} from "@monana/utils";

type OrderItem = {
  name: string;
  quantity: string | number;
  unit?: string;
  price?: string | number;
};

type OrderPayment = {
  id?: string;
  status: string;
  reference: string | null;
  amount?: string | number;
  method?: string;
  provider?: string | null;
  providerReference?: string | null;
  payerPhone?: string | null;
  paidAt?: string | null;
  failureReason?: string | null;
  createdAt?: string;
  updatedAt?: string;
};

type OrderSubscription = {
  id: string;
  status?: string;
  frequency?: string;
  address?: string;
  package?: { name?: string | null } | null;
};

type Order = {
  id: string;
  module: string;
  status: string;
  total: string | number;
  subtotal?: string | number;
  deliveryFee?: string | number;
  address: string | null;
  note: string | null;
  giftToName?: string | null;
  giftToPhone?: string | null;
  isEmergency?: boolean;
  emergencyFee?: string | number | null;
  mealSlot: string | null;
  channel?: string;
  orderType?: string | null;
  subscriptionId?: string | null;
  subscription?: OrderSubscription | null;
  scheduledFor?: string | null;
  createdAt: string;
  updatedAt?: string;
  paymentTiming?: "PAY_NOW" | "PAY_ON_DELIVERY";
  submittedAt?: string | null;
  payOnDeliveryRejectedAt?: string | null;
  user: { name: string | null; phone: string };
  items: OrderItem[];
  payment?: OrderPayment | null;
};

type OrdersResponse = Order[] | { items: Order[]; meta: { total: number } };

const NEXT_STATUS: Record<string, string> = {
  PENDING: "CONFIRMED",
  CONFIRMED: "PREPARING",
  PREPARING: "ON_THE_WAY",
  ON_THE_WAY: "DELIVERED",
};

const PENDING_STATUSES = new Set(["PENDING", "CONFIRMED", "PREPARING", "ON_THE_WAY"]);

const STATUS_FILTERS = ["", "PENDING", "CONFIRMED", "PREPARING", "ON_THE_WAY", "DELIVERED", "CANCELLED"] as const;

function formatOrderDate(iso: string, locale: "en" | "sw") {
  const tag = locale === "sw" ? "sw-TZ" : "en-GB";
  return new Date(iso).toLocaleString(tag, {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatTimestamp(iso: string | null | undefined, locale: "en" | "sw") {
  if (!iso) return "—";
  const tag = locale === "sw" ? "sw-TZ" : "en-GB";
  return new Date(iso).toLocaleString(tag, {
    timeZone: "Africa/Dar_es_Salaam",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function lineTotal(item: OrderItem) {
  const qty = Number(item.quantity);
  const price = Number(item.price ?? 0);
  return qty * price;
}

function moduleIcon(module: string) {
  if (module === "RESTAURANT") return "🍽️";
  if (module === "GROCERY") return "🛒";
  if (module === "CATERING") return "🍱";
  return "📦";
}

function paymentTimingLabel(value: string | undefined, locale: "en" | "sw") {
  if (value === "PAY_ON_DELIVERY") return locale === "sw" ? "Lipa ukifika" : "Pay on delivery";
  if (value === "PAY_NOW") return locale === "sw" ? "Lipa sasa" : "Pay now";
  return value ?? "—";
}

type OrderListProps = {
  items: Order[];
  busyId: string | null;
  locale: "en" | "sw";
  t: (key: AdminMessageKey) => string;
  tf: (key: AdminMessageKey, vars: Record<string, string | number>) => string;
  slotLabel: (slot: string) => string;
  onSelect: (order: Order) => void;
  onAdvance: (id: string, status: string) => void;
  onCancel: (id: string) => void;
};

function OrderList({
  items,
  busyId,
  locale,
  t,
  tf,
  slotLabel,
  onSelect,
  onAdvance,
  onCancel,
}: OrderListProps) {
  return (
    <div className="admin-table-wrap">
      <table
        className="admin-table admin-compact-table admin-orders-table"
        data-testid="admin-orders-list"
      >
        <thead>
          <tr>
            <th>{t("order")}</th>
            <th>{t("customer")}</th>
            <th>{t("module")}</th>
            <th>{t("total")}</th>
            <th>{t("status")}</th>
            <th>{t("date")}</th>
            <th>{t("actions")}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((o) => {
            const next = NEXT_STATUS[o.status];
            const busy = busyId === o.id;
            const needsApproval = needsPayOnDeliveryApproval(o);
            const podRejected = isPayOnDeliveryRejected(o);
            const advanceBlocked = next ? orderFulfillmentBlockedReason(o, locale) : null;

            return (
              <tr
                key={o.id}
                className={`admin-compact-row admin-compact-row--${o.status.toLowerCase()}`}
                data-testid="admin-order-row"
                data-order-id={o.id}
                tabIndex={0}
                onClick={() => onSelect(o)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelect(o);
                  }
                }}
              >
                <td>
                  <div className="admin-compact-table__ref">
                    <span className="admin-compact-table__icon" aria-hidden>
                      {moduleIcon(o.module)}
                    </span>
                    <div className="admin-compact-table__customer">
                      <strong>{orderRef(o.id)}</strong>
                      <small>
                        {tf("orderItemCount", { n: o.items.length })}
                        {o.mealSlot ? ` · ${slotLabel(o.mealSlot)}` : ""}
                      </small>
                    </div>
                  </div>
                </td>
                <td>
                  <div className="admin-compact-table__person">
                    <span className="admin-order-card__avatar" aria-hidden>
                      {userInitials(o.user.name, o.user.phone)}
                    </span>
                    <div className="admin-compact-table__customer">
                      <strong>{o.user.name?.trim() || o.user.phone}</strong>
                      <small>{o.user.phone}</small>
                    </div>
                  </div>
                </td>
                <td>
                  <div className="admin-compact-table__module-cell">
                    <StatusBadge status={o.module} />
                    {o.isEmergency ? (
                      <span
                        className="admin-emergency-badge"
                        title={t("emergencyBadgeTitle")}
                        aria-label={t("emergencyBadgeTitle")}
                      >
                        🚨
                        {t("emergencyBadgeShort")}
                      </span>
                    ) : null}
                  </div>
                </td>
                <td>
                  <span className="admin-compact-table__amount">{formatMoney(o.total)}</span>
                </td>
                <td>
                  <div className="admin-compact-table__status">
                    <span
                      className={`admin-order-status-pill admin-order-status-pill--${o.status.toLowerCase()}`}
                    >
                      {orderStatusLabel(locale, o.status)}
                    </span>
                    {needsApproval ? (
                      <span
                        className="admin-compact-table__flag"
                        title={t("payLaterRequestAwaiting")}
                        aria-label={t("payLaterRequestAwaiting")}
                      >
                        ⏳
                      </span>
                    ) : podRejected ? (
                      <span
                        className="admin-compact-table__flag"
                        title={t("payLaterRejectedAwaitingPayment")}
                        aria-label={t("payLaterRejectedAwaitingPayment")}
                      >
                        💳
                      </span>
                    ) : advanceBlocked ? (
                      <span
                        className="admin-compact-table__flag"
                        title={advanceBlocked}
                        aria-label={advanceBlocked}
                      >
                        💳
                      </span>
                    ) : null}
                  </div>
                </td>
                <td>
                  <span className="admin-compact-table__date">
                    {formatOrderDate(o.createdAt, locale)}
                  </span>
                </td>
                <td>
                  <div
                    className="admin-compact-table__actions"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      className="admin-btn secondary sm"
                      onClick={() => onSelect(o)}
                    >
                      {t("viewOrderDetails")}
                    </button>
                    {next ? (
                      <button
                        type="button"
                        className="admin-btn sm"
                        disabled={busy || !!advanceBlocked}
                        title={advanceBlocked ?? undefined}
                        onClick={() => onAdvance(o.id, o.status)}
                      >
                        {tf("advanceTo", { status: orderStatusLabel(locale, next) })}
                      </button>
                    ) : null}
                    {o.status !== "CANCELLED" && o.status !== "DELIVERED" ? (
                      <button
                        type="button"
                        className="admin-btn sm danger"
                        disabled={busy}
                        onClick={() => onCancel(o.id)}
                      >
                        {t("cancel")}
                      </button>
                    ) : null}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default function AdminOrdersPage() {
  const { t, tf, locale, slotLabel } = useAdminLocale();
  const searchParams = useSearchParams();
  const [orders, setOrders] = useState<Order[]>([]);
  const [filter, setFilter] = useState("");
  const [moduleFilter, setModuleFilter] = useState("");
  const [emergencyFilter, setEmergencyFilter] = useState<"" | "1" | "0">("");
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Order | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    const q = searchParams.get("q");
    setSearch(q ?? "");
    const module = searchParams.get("module");
    if (module && ["RESTAURANT", "GROCERY", "CATERING"].includes(module)) {
      setModuleFilter(module);
    } else {
      setModuleFilter("");
    }
  }, [searchParams]);

  function load() {
    setLoading(true);
    const q = new URLSearchParams({ limit: "100" });
    if (filter) q.set("status", filter);
    if (moduleFilter) q.set("module", moduleFilter);
    if (emergencyFilter) q.set("emergency", emergencyFilter);
    if (search.trim()) q.set("q", search.trim());
    apiGet<OrdersResponse>(`/api/orders?${q}`)
      .then((data) => setOrders(normalizeApiList(data)))
      .catch((e) => setError(e instanceof Error ? e.message : t("error")))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    load();
  }, [filter, moduleFilter, emergencyFilter, search]);

  const stats = useMemo(() => {
    const pending = orders.filter((o) => PENDING_STATUSES.has(o.status)).length;
    const restaurant = orders.filter((o) => o.module === "RESTAURANT").length;
    const grocery = orders.filter((o) => o.module === "GROCERY").length;
    const catering = orders.filter((o) => o.module === "CATERING").length;
    const value = orders.reduce((sum, o) => sum + Number(o.total), 0);
    const delivered = orders.filter((o) => o.status === "DELIVERED").length;
    return { pending, restaurant, grocery, catering, value, delivered };
  }, [orders]);

  const restaurantOrders = useMemo(
    () => orders.filter((o) => o.module === "RESTAURANT"),
    [orders]
  );
  const groceryOrders = useMemo(() => orders.filter((o) => o.module === "GROCERY"), [orders]);
  const cateringOrders = useMemo(() => orders.filter((o) => o.module === "CATERING"), [orders]);

  async function advance(id: string, status: string) {
    const next = NEXT_STATUS[status];
    if (!next) return;
    setBusyId(id);
    try {
      await apiPatch(`/api/orders/${id}`, { status: next });
      load();
      if (selected?.id === id) {
        setSelected((prev) => (prev ? { ...prev, status: next } : null));
      }
    } catch (e) {
      alert(e instanceof Error ? e.message : t("error"));
    } finally {
      setBusyId(null);
    }
  }

  async function cancel(id: string) {
    if (!confirm(t("cancelOrderConfirm"))) return;
    setBusyId(id);
    try {
      await apiPatch(`/api/orders/${id}`, { status: "CANCELLED" });
      load();
      if (selected?.id === id) {
        setSelected((prev) => (prev ? { ...prev, status: "CANCELLED" } : null));
      }
    } catch (e) {
      alert(e instanceof Error ? e.message : t("error"));
    } finally {
      setBusyId(null);
    }
  }

  function statusLabel(status: string) {
    if (!status) return t("allStatuses");
    return orderStatusLabel(locale, status);
  }

  const selectedItemsSum = selected
    ? selected.items.reduce((sum, item) => sum + lineTotal(item), 0)
    : 0;
  const selectedHasItemPrices = selected
    ? selected.items.some((item) => item.price != null)
    : false;

  return (
    <div className="admin-dash admin-dash--orders">
      <AdminPageHeader
        title={t("orders")}
        actions={
          <button type="button" className="admin-btn secondary sm" onClick={load}>
            {t("refresh")}
          </button>
        }
      />

      <div className="admin-kpi-grid">
        <AdminKpiCard
          label={t("orders")}
          value={orders.length}
          trend={tf("shownCount", { n: orders.length })}
          tone="accent"
        />
        <AdminKpiCard
          label={t("pendingShort")}
          value={stats.pending}
          trend={t("needsAction")}
          tone="warning"
          trendUp={false}
        />
        <AdminKpiCard
          label={t("restaurantOrders")}
          value={stats.restaurant}
          trend={`${t("navGrocery")} ${stats.grocery} · ${t("navCatering")} ${stats.catering}`}
          tone="restaurant"
        />
        <AdminKpiCard
          label={t("totalValue")}
          value={formatMoney(stats.value)}
          trend={tf("deliveredCount", { n: stats.delivered })}
          tone="success"
        />
      </div>

      <AdminPanel title={t("filter")} badge={tf("shownCount", { n: orders.length })}>
        <div className="admin-panel__body-pad">
          <div className="admin-order-filters">
            <div className="admin-order-filters__search">
              <input
                type="search"
                className="admin-crud-form__input"
                placeholder={t("searchOrders")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label={t("searchOrdersAria")}
              />
            </div>
          </div>

          <div className="admin-order-status-chips" role="group" aria-label={t("module")}>
            {["", "RESTAURANT", "GROCERY", "CATERING"].map((module) => (
              <button
                key={module || "all"}
                type="button"
                className={`admin-order-status-chip${moduleFilter === module ? " is-active" : ""}`}
                onClick={() => setModuleFilter(module)}
              >
                {module ? t(module === "RESTAURANT" ? "navRestaurant" : module === "GROCERY" ? "navGrocery" : "navCatering") : t("allModules")}
              </button>
            ))}
          </div>

          <div className="admin-order-status-chips" role="group" aria-label={t("filterStatusAria")}>
            {STATUS_FILTERS.map((status) => (
              <button
                key={status || "all"}
                type="button"
                className={`admin-order-status-chip${filter === status ? " is-active" : ""}`}
                onClick={() => setFilter(status)}
              >
                {statusLabel(status)}
              </button>
            ))}
          </div>

          <div className="admin-order-status-chips" role="group" aria-label={t("emergencyBadgeTitle")}>
            {(["", "1", "0"] as const).map((value) => (
              <button
                key={value || "all"}
                type="button"
                className={`admin-order-status-chip${emergencyFilter === value ? " is-active" : ""}`}
                onClick={() => setEmergencyFilter(value)}
              >
                {value === "1" ? `🚨 ${t("emergencyBadgeTitle")}` : value === "0" ? t("emergencyRegularOnly") : t("allModules")}
              </button>
            ))}
          </div>
        </div>
      </AdminPanel>

      {error && <p className="admin-error">{error}</p>}

      {loading ? (
        <AdminPanel title={t("ordersList")}>
          <AdminLoading label={t("loadingOrders")} />
        </AdminPanel>
      ) : orders.length === 0 ? (
        <AdminPanel title={t("ordersList")}>
          <div className="admin-order-empty">
            <span aria-hidden>📋</span>
            <p>{t("noOrdersMatch")}</p>
          </div>
        </AdminPanel>
      ) : (
        <div className="admin-orders-sections">
          <AdminPanel
            title={t("restaurantOrdersSection")}
            badge={tf("shownCount", { n: restaurantOrders.length })}
            className="admin-orders-section admin-orders-section--restaurant"
          >
            {restaurantOrders.length === 0 ? (
              <div className="admin-order-empty admin-order-empty--section">
                <span aria-hidden>🍽️</span>
                <p>{t("noRestaurantOrders")}</p>
              </div>
            ) : (
              <OrderList
                items={restaurantOrders}
                busyId={busyId}
                locale={locale}
                t={t}
                tf={tf}
                slotLabel={slotLabel}
                onSelect={setSelected}
                onAdvance={advance}
                onCancel={cancel}
              />
            )}
          </AdminPanel>

          <AdminPanel
            title={t("groceryOrdersSection")}
            badge={tf("shownCount", { n: groceryOrders.length })}
            className="admin-orders-section admin-orders-section--grocery"
          >
            {groceryOrders.length === 0 ? (
              <div className="admin-order-empty admin-order-empty--section">
                <span aria-hidden>🛒</span>
                <p>{t("noGroceryOrders")}</p>
              </div>
            ) : (
              <OrderList
                items={groceryOrders}
                busyId={busyId}
                locale={locale}
                t={t}
                tf={tf}
                slotLabel={slotLabel}
                onSelect={setSelected}
                onAdvance={advance}
                onCancel={cancel}
              />
            )}
          </AdminPanel>

          <AdminPanel
            title={t("cateringOrdersSection")}
            badge={tf("shownCount", { n: cateringOrders.length })}
            className="admin-orders-section admin-orders-section--catering"
          >
            {cateringOrders.length === 0 ? (
              <div className="admin-order-empty admin-order-empty--section">
                <span aria-hidden>🍱</span>
                <p>{t("noCateringOrders")}</p>
              </div>
            ) : (
              <OrderList
                items={cateringOrders}
                busyId={busyId}
                locale={locale}
                t={t}
                tf={tf}
                slotLabel={slotLabel}
                onSelect={setSelected}
                onAdvance={advance}
                onCancel={cancel}
              />
            )}
          </AdminPanel>
        </div>
      )}

      {selected ? (
        <div className="admin-modal-overlay admin-modal-overlay--spacious" onClick={() => setSelected(null)}>
          <div
            className="admin-modal admin-modal--catalog admin-modal--order-detail"
            role="dialog"
            aria-modal="true"
            data-testid="admin-order-detail-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="admin-modal__head">
              <div className="admin-order-detail__head">
                <span className="admin-order-detail__icon" aria-hidden>
                  {moduleIcon(selected.module)}
                </span>
                <div>
                  <h2>{t("orderDetails")}</h2>
                  <p className="admin-modal__sub">
                    {orderRef(selected.id)} · {formatOrderDate(selected.createdAt, locale)}
                  </p>
                </div>
                <span
                  className={`admin-order-status-pill admin-order-status-pill--${selected.status.toLowerCase()}`}
                >
                  {orderStatusLabel(locale, selected.status)}
                </span>
              </div>
            </header>

            <div className="admin-order-detail">
              <section className="admin-order-detail__section" data-testid="order-customer-details">
                <h3 className="admin-form-section__title">{t("customer")}</h3>
                <AdminUserCell name={selected.user.name} phone={selected.user.phone} />
                <dl className="admin-detail-kv" style={{ marginTop: "0.65rem" }}>
                  <dt>{t("phone")}</dt>
                  <dd>{selected.user.phone}</dd>
                </dl>
                <div className="admin-order-detail__chips">
                  <StatusBadge status={selected.module} />
                  {selected.mealSlot ? (
                    <span className="admin-kitchen-pill">{slotLabel(selected.mealSlot)}</span>
                  ) : null}
                </div>
              </section>

              <section className="admin-order-detail__section">
                <h3 className="admin-form-section__title">{t("orderInfo")}</h3>
                <dl className="admin-detail-kv" data-testid="order-details-info">
                  <dt>{t("orderIdLabel")}</dt>
                  <dd>
                    <code className="admin-payment-ref">{selected.id}</code>
                  </dd>
                  <dt>{t("module")}</dt>
                  <dd>
                    <StatusBadge status={selected.module} />
                    {selected.isEmergency ? (
                      <span className="admin-emergency-badge" title={t("emergencyBadgeTitle")}>
                        🚨 {t("emergencyBadgeShort")}
                      </span>
                    ) : null}
                  </dd>
                  {selected.isEmergency ? (
                    <>
                      <dt>{t("emergencyBadgeTitle")}</dt>
                      <dd>{t("emergencyOrderNote")}</dd>
                      {selected.emergencyFee != null ? (
                        <>
                          <dt>{t("emergencyFeeLabel")}</dt>
                          <dd>{formatMoney(selected.emergencyFee)}</dd>
                        </>
                      ) : null}
                    </>
                  ) : null}
                  {selected.orderType ? (
                    <>
                      <dt>{t("orderTypeField")}</dt>
                      <dd>{selected.orderType.replace(/_/g, " ")}</dd>
                    </>
                  ) : null}
                  {selected.channel ? (
                    <>
                      <dt>{t("channel")}</dt>
                      <dd>{selected.channel}</dd>
                    </>
                  ) : null}
                  {selected.paymentTiming ? (
                    <>
                      <dt>{t("paymentTimingLabel")}</dt>
                      <dd>{paymentTimingLabel(selected.paymentTiming, locale)}</dd>
                    </>
                  ) : null}
                  {selected.mealSlot ? (
                    <>
                      <dt>{t("slot")}</dt>
                      <dd>{slotLabel(selected.mealSlot)}</dd>
                    </>
                  ) : null}
                </dl>
                <h3 className="admin-form-section__title" style={{ marginTop: "1rem" }}>
                  {t("timestampsLabel")}
                </h3>
                <dl className="admin-detail-kv" data-testid="order-timestamps">
                  <dt>{t("createdAtLabel")}</dt>
                  <dd>{formatTimestamp(selected.createdAt, locale)}</dd>
                  <dt>{t("updatedAtLabel")}</dt>
                  <dd>{formatTimestamp(selected.updatedAt, locale)}</dd>
                  <dt>{t("submittedAtLabel")}</dt>
                  <dd>{formatTimestamp(selected.submittedAt, locale)}</dd>
                  <dt>{t("scheduledForLabel")}</dt>
                  <dd>{formatTimestamp(selected.scheduledFor, locale)}</dd>
                  {selected.payOnDeliveryRejectedAt ? (
                    <>
                      <dt>{t("payLaterRejectedLabel")}</dt>
                      <dd>{formatTimestamp(selected.payOnDeliveryRejectedAt, locale)}</dd>
                    </>
                  ) : null}
                </dl>
              </section>

              <section className="admin-order-detail__section">
                <h3 className="admin-form-section__title">{t("deliveryAddress")}</h3>
                <p className="admin-order-detail__text">{selected.address ?? t("noAddress")}</p>
                <h3 className="admin-form-section__title">{t("deliveryExtraDetails")}</h3>
                <p className="admin-order-detail__text">{selected.note ?? t("noExtraDetails")}</p>
                {selected.giftToName || selected.giftToPhone ? (
                  <>
                    <h3 className="admin-form-section__title">{t("giftFor")}</h3>
                    <p className="admin-order-detail__text" data-testid="order-gift-details">
                      {[selected.giftToName, selected.giftToPhone].filter(Boolean).join(" · ")}
                    </p>
                  </>
                ) : null}
              </section>

              <section className="admin-order-detail__section">
                <h3 className="admin-form-section__title">{t("progress")}</h3>
                <AdminOrderTimeline status={selected.status} locale={locale} />
              </section>

              <section className="admin-order-detail__section">
                <h3 className="admin-form-section__title">{t("itemsInOrder")}</h3>
                <ul className="admin-order-detail__items">
                  {selected.items.map((item, idx) => (
                    <li key={`${item.name}-${idx}`}>
                      <span className="admin-order-detail__item-icon" aria-hidden>
                        {selected.module === "RESTAURANT"
                          ? "🍽️"
                          : selected.module === "CATERING"
                            ? "🍱"
                            : "🏷️"}
                      </span>
                      <span className="admin-order-detail__item-copy">
                        <strong>{item.name}</strong>
                        <small>
                          × {item.quantity}
                          {item.unit ? ` ${item.unit}` : ""}
                          {item.price != null ? ` · ${formatMoney(item.price)} each` : ""}
                        </small>
                      </span>
                      {item.price != null ? (
                        <span className="admin-order-detail__item-total">{formatMoney(lineTotal(item))}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
                <div className="admin-detail-breakdown" data-testid="order-totals">
                  <dl className="admin-detail-kv">
                    <dt>{t("subtotal")}</dt>
                    <dd>
                      {selected.subtotal != null
                        ? formatMoney(selected.subtotal)
                        : selectedHasItemPrices
                          ? formatMoney(selectedItemsSum)
                          : "—"}
                    </dd>
                    <dt>{t("deliveryFee")}</dt>
                    <dd>
                      {selected.deliveryFee != null ? formatMoney(selected.deliveryFee) : "—"}
                    </dd>
                    {selected.emergencyFee != null ? (
                      <>
                        <dt>🚨 {t("emergencyFeeLabel")}</dt>
                        <dd>{formatMoney(selected.emergencyFee)}</dd>
                      </>
                    ) : null}
                    <dt>{t("total")}</dt>
                    <dd>
                      <strong>{formatMoney(selected.total)}</strong>
                    </dd>
                  </dl>
                </div>
              </section>

              <section className="admin-order-detail__section">
                <h3 className="admin-form-section__title">{t("paymentStatus")}</h3>
                {selected.payment ? (
                  <div className="admin-detail-payment-box" data-testid="order-payment-details">
                    <div className="admin-order-detail__payment">
                      <StatusBadge status={selected.payment.status} />
                      <span>{paymentStatusLabel(locale, selected.payment.status)}</span>
                      {selected.payment.reference ? (
                        <code className="admin-payment-ref">{selected.payment.reference}</code>
                      ) : (
                        <span className="admin-payment-ref admin-payment-ref--empty">
                          {t("noReference")}
                        </span>
                      )}
                    </div>
                    <dl className="admin-detail-kv">
                      <dt>{t("amount")}</dt>
                      <dd>
                        {selected.payment.amount != null
                          ? formatMoney(selected.payment.amount)
                          : "—"}
                      </dd>
                      <dt>{t("paymentMethod")}</dt>
                      <dd>{paymentMethodLabel(selected.payment.method)}</dd>
                      <dt>{t("reference")}</dt>
                      <dd>{selected.payment.reference ?? "—"}</dd>
                      {selected.payment.provider ? (
                        <>
                          <dt>{t("providerLabel")}</dt>
                          <dd>{selected.payment.provider}</dd>
                        </>
                      ) : null}
                      {selected.payment.providerReference ? (
                        <>
                          <dt>{t("providerReference")}</dt>
                          <dd>{selected.payment.providerReference}</dd>
                        </>
                      ) : null}
                      <dt>{t("payerPhone")}</dt>
                      <dd>{selected.payment.payerPhone ?? "—"}</dd>
                      <dt>{t("paidAt")}</dt>
                      <dd>{formatTimestamp(selected.payment.paidAt, locale)}</dd>
                      {selected.payment.failureReason ? (
                        <>
                          <dt>{t("failureReason")}</dt>
                          <dd>{selected.payment.failureReason}</dd>
                        </>
                      ) : null}
                      {selected.payment.createdAt ? (
                        <>
                          <dt>{t("createdAtLabel")}</dt>
                          <dd>{formatTimestamp(selected.payment.createdAt, locale)}</dd>
                        </>
                      ) : null}
                      {selected.payment.updatedAt ? (
                        <>
                          <dt>{t("updatedAtLabel")}</dt>
                          <dd>{formatTimestamp(selected.payment.updatedAt, locale)}</dd>
                        </>
                      ) : null}
                    </dl>
                  </div>
                ) : (
                  <p className="admin-order-detail__text">{t("noPayment")}</p>
                )}
              </section>

              {selected.subscription || selected.subscriptionId ? (
                <section className="admin-order-detail__section">
                  <h3 className="admin-form-section__title">{t("linkedSubscription")}</h3>
                  <dl className="admin-detail-kv" data-testid="order-subscription-details">
                    <dt>{t("linkedSubscription")}</dt>
                    <dd>
                      <Link href="/admin/grocery/subscriptions" className="admin-link">
                        {selected.subscription?.package?.name ??
                          selected.subscription?.id ??
                          selected.subscriptionId}
                      </Link>
                    </dd>
                    {selected.subscription?.status ? (
                      <>
                        <dt>{t("status")}</dt>
                        <dd>
                          <StatusBadge status={selected.subscription.status} />
                        </dd>
                      </>
                    ) : null}
                    {selected.subscription?.frequency ? (
                      <>
                        <dt>{t("frequency")}</dt>
                        <dd>{frequencyLabel(selected.subscription.frequency, locale)}</dd>
                      </>
                    ) : null}
                    {selected.subscription?.address ? (
                      <>
                        <dt>{t("deliveryAddress")}</dt>
                        <dd>{selected.subscription.address}</dd>
                      </>
                    ) : null}
                  </dl>
                </section>
              ) : null}

              {needsPayOnDeliveryApproval(selected) ? (
                <div className="admin-payment-card__alert">
                  <span aria-hidden>⏳</span>
                  {t("payLaterRequestAwaiting")}
                </div>
              ) : isPayOnDeliveryRejected(selected) ? (
                <div className="admin-payment-card__alert">
                  <span aria-hidden>💳</span>
                  {t("payLaterRejectedAwaitingPayment")}
                </div>
              ) : NEXT_STATUS[selected.status] &&
                orderFulfillmentBlockedReason(selected, locale) ? (
                <div className="admin-payment-card__alert">
                  <span aria-hidden>💳</span>
                  {orderFulfillmentBlockedReason(selected, locale)}
                </div>
              ) : null}

              <footer className="admin-order-detail__foot">
                <div className="admin-order-detail__total">
                  <span>{t("total")}</span>
                  <strong>{formatMoney(selected.total)}</strong>
                </div>
                <div className="admin-order-detail__actions">
                  {NEXT_STATUS[selected.status] ? (
                    <button
                      type="button"
                      className="admin-btn"
                      disabled={
                        busyId === selected.id ||
                        !!orderFulfillmentBlockedReason(selected, locale)
                      }
                      title={orderFulfillmentBlockedReason(selected, locale) ?? undefined}
                      onClick={() => advance(selected.id, selected.status)}
                    >
                      {tf("advanceTo", {
                        status: orderStatusLabel(locale, NEXT_STATUS[selected.status]),
                      })}
                    </button>
                  ) : null}
                  {selected.status !== "CANCELLED" && selected.status !== "DELIVERED" ? (
                    <button
                      type="button"
                      className="admin-btn danger"
                      disabled={busyId === selected.id}
                      onClick={() => cancel(selected.id)}
                    >
                      {t("cancel")}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="admin-btn secondary"
                    onClick={() => setSelected(null)}
                    data-testid="order-detail-close"
                  >
                    {t("closeDetails")}
                  </button>
                </div>
              </footer>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
