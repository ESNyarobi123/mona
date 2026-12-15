"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { apiGet, apiPost, normalizeApiList } from "../../../../lib/admin-api";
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
import { AdminLoading } from "../../../../components/admin/dashboard/AdminLoading";
import { useAdminLocale } from "../../../../components/admin/AdminLocaleProvider";
import { frequencyLabel } from "@monana/utils";

type PaymentOrderItem = {
  name: string;
  quantity: string | number;
  unit?: string;
  price?: string | number;
};

type PaymentOrderSubscription = {
  id: string;
  status?: string;
  frequency?: string;
  address?: string;
  package?: { name?: string | null } | null;
};

type PaymentOrder = {
  id: string;
  module: string;
  total: string | number;
  subtotal?: string | number;
  deliveryFee?: string | number;
  status?: string;
  paymentTiming?: string;
  submittedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
  scheduledFor?: string | null;
  payOnDeliveryRejectedAt?: string | null;
  address?: string | null;
  note?: string | null;
  channel?: string;
  orderType?: string | null;
  subscriptionId?: string | null;
  items?: PaymentOrderItem[];
  subscription?: PaymentOrderSubscription | null;
};

type Payment = {
  id: string;
  status: string;
  amount: string | number;
  reference: string | null;
  orderId: string;
  method?: string;
  provider?: string | null;
  providerReference?: string | null;
  payerPhone?: string | null;
  paidAt?: string | null;
  failureReason?: string | null;
  createdAt: string;
  updatedAt?: string;
  user: { name: string | null; phone: string; email?: string | null };
  order: PaymentOrder;
};

type PaymentsResponse = Payment[] | { items: Payment[]; meta: { total: number } };

const STATUS_FILTERS = ["", "AWAITING_CONFIRMATION", "PENDING", "PAID", "FAILED"] as const;

function formatPaymentDate(iso: string, locale: "en" | "sw") {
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

function lineTotal(item: PaymentOrderItem) {
  return Number(item.quantity) * Number(item.price ?? 0);
}

function paymentRef(id: string) {
  return `#${id.slice(-6).toUpperCase()}`;
}

function moduleIcon(module: string) {
  if (module === "RESTAURANT") return "🍽️";
  if (module === "GROCERY") return "🛒";
  if (module === "CATERING") return "🍱";
  return "💳";
}

function statusPillClass(status: string) {
  return status.toLowerCase().replace(/_/g, "-");
}

function paymentTimingLabel(value: string | undefined, locale: "en" | "sw") {
  if (value === "PAY_ON_DELIVERY") return locale === "sw" ? "Lipa ukifika" : "Pay on delivery";
  if (value === "PAY_NOW") return locale === "sw" ? "Lipa sasa" : "Pay now";
  return value ?? "—";
}

type PaymentListProps = {
  items: Payment[];
  busyId: string | null;
  locale: "en" | "sw";
  t: (key: AdminMessageKey) => string;
  onSelect: (payment: Payment) => void;
  onConfirm: (paymentId: string, action: "confirm" | "reject") => void;
};

function PaymentList({ items, busyId, locale, t, onSelect, onConfirm }: PaymentListProps) {
  return (
    <div className="admin-table-wrap">
      <table
        className="admin-table admin-compact-table admin-payments-table"
        data-testid="admin-payments-list"
      >
        <thead>
          <tr>
            <th>{t("reference")}</th>
            <th>{t("customer")}</th>
            <th>{t("order")}</th>
            <th>{t("amount")}</th>
            <th>{t("paymentMethod")}</th>
            <th>{t("status")}</th>
            <th>{t("date")}</th>
            <th>{t("actions")}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((p) => {
            const busy = busyId === p.id;
            const needsAction = p.status === "AWAITING_CONFIRMATION";
            const payOnDelivery = p.order.paymentTiming === "PAY_ON_DELIVERY" && !p.order.submittedAt;

            return (
              <tr
                key={p.id}
                className={`admin-compact-row admin-compact-row--${statusPillClass(p.status)}`}
                data-testid="admin-payment-row"
                data-payment-id={p.id}
                tabIndex={0}
                onClick={() => onSelect(p)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelect(p);
                  }
                }}
              >
                <td>
                  <div className="admin-compact-table__ref">
                    <span className="admin-compact-table__icon" aria-hidden>
                      💳
                    </span>
                    <div className="admin-compact-table__customer">
                      <strong>{paymentRef(p.id)}</strong>
                      <small>
                        {p.reference ? (
                          <code className="admin-payment-ref admin-payment-ref--inline">
                            {p.reference}
                          </code>
                        ) : (
                          t("noReference")
                        )}
                      </small>
                    </div>
                  </div>
                </td>
                <td>
                  <div className="admin-compact-table__person">
                    <span className="admin-order-card__avatar" aria-hidden>
                      {userInitials(p.user.name, p.user.phone)}
                    </span>
                    <div className="admin-compact-table__customer">
                      <strong>{p.user.name?.trim() || p.user.phone}</strong>
                      <small>{p.user.phone}</small>
                    </div>
                  </div>
                </td>
                <td>
                  <div className="admin-compact-table__ref">
                    <span className="admin-compact-table__icon" aria-hidden>
                      {moduleIcon(p.order.module)}
                    </span>
                    <div className="admin-compact-table__customer">
                      <strong>{orderRef(p.order.id)}</strong>
                      <small>{orderStatusLabel(locale, p.order.status ?? "")}</small>
                      <StatusBadge status={p.order.module} />
                    </div>
                  </div>
                </td>
                <td>
                  <span className="admin-compact-table__amount">{formatMoney(p.amount)}</span>
                  {Number(p.order.total) !== Number(p.amount) ? (
                    <small className="admin-compact-table__sub">
                      {t("order")}: {formatMoney(p.order.total)}
                    </small>
                  ) : null}
                </td>
                <td>
                  <span className="admin-compact-table__method">
                    {paymentMethodLabel(p.method)}
                  </span>
                </td>
                <td>
                  <div className="admin-compact-table__status">
                    <span
                      className={`admin-payment-status-pill admin-payment-status-pill--${statusPillClass(p.status)}`}
                    >
                      {paymentStatusLabel(locale, p.status)}
                    </span>
                    {needsAction ? (
                      <span
                        className="admin-compact-table__flag"
                        title={payOnDelivery ? t("payOnDeliveryAwaiting") : t("needsAction")}
                        aria-label={payOnDelivery ? t("payOnDeliveryAwaiting") : t("needsAction")}
                      >
                        ⏳
                      </span>
                    ) : null}
                  </div>
                </td>
                <td>
                  <span className="admin-compact-table__date">
                    {formatPaymentDate(p.createdAt, locale)}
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
                      onClick={() => onSelect(p)}
                    >
                      {t("viewPaymentDetails")}
                    </button>
                    {needsAction ? (
                      <>
                        <button
                          type="button"
                          className="admin-btn sm"
                          disabled={busy}
                          onClick={() => onConfirm(p.id, "confirm")}
                        >
                          {t("confirm")}
                        </button>
                        <button
                          type="button"
                          className="admin-btn sm danger"
                          disabled={busy}
                          onClick={() => onConfirm(p.id, "reject")}
                        >
                          {t("reject")}
                        </button>
                      </>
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

export default function AdminPaymentsPage() {
  const { t, tf, locale } = useAdminLocale();
  const searchParams = useSearchParams();
  const [payments, setPayments] = useState<Payment[]>([]);
  const [filter, setFilter] = useState("AWAITING_CONFIRMATION");
  const [moduleFilter, setModuleFilter] = useState("");
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Payment | null>(null);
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
    if (search.trim()) q.set("q", search.trim());
    apiGet<PaymentsResponse>(`/api/payments?${q}`)
      .then((data) => setPayments(normalizeApiList(data)))
      .catch((e) => setError(e instanceof Error ? e.message : t("error")))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    load();
  }, [filter, moduleFilter, search]);

  const stats = useMemo(() => {
    const awaiting = payments.filter((p) => p.status === "AWAITING_CONFIRMATION").length;
    const paid = payments.filter((p) => p.status === "PAID").length;
    const failed = payments.filter((p) => p.status === "FAILED").length;
    const total = payments.reduce((sum, p) => sum + Number(p.amount), 0);
    const restaurant = payments.filter((p) => p.order.module === "RESTAURANT").length;
    const grocery = payments.filter((p) => p.order.module === "GROCERY").length;
    const catering = payments.filter((p) => p.order.module === "CATERING").length;
    return { awaiting, paid, failed, total, restaurant, grocery, catering };
  }, [payments]);

  const restaurantPayments = useMemo(
    () => payments.filter((p) => p.order.module === "RESTAURANT"),
    [payments]
  );
  const groceryPayments = useMemo(
    () => payments.filter((p) => p.order.module === "GROCERY"),
    [payments]
  );
  const cateringPayments = useMemo(
    () => payments.filter((p) => p.order.module === "CATERING"),
    [payments]
  );

  async function confirmPayment(paymentId: string, action: "confirm" | "reject") {
    const prompt = action === "confirm" ? t("confirmPaymentPrompt") : t("rejectPaymentPrompt");
    if (!confirm(prompt)) return;

    setBusyId(paymentId);
    try {
      await apiPost("/api/payments/confirm", { paymentId, action });
      load();
      if (selected?.id === paymentId) {
        setSelected((prev) =>
          prev ? { ...prev, status: action === "confirm" ? "PAID" : "FAILED" } : null
        );
      }
    } catch (e) {
      alert(e instanceof Error ? e.message : t("error"));
    } finally {
      setBusyId(null);
    }
  }

  function filterLabel(status: string) {
    if (!status) return t("all");
    return paymentStatusLabel(locale, status);
  }

  const selectedPayOnDelivery = selected
    ? selected.order.paymentTiming === "PAY_ON_DELIVERY" && !selected.order.submittedAt
    : false;

  return (
    <div className="admin-dash admin-dash--payments">
      <AdminPageHeader
        title={t("payments")}
        actions={
          <button type="button" className="admin-btn secondary sm" onClick={load}>
            {t("refresh")}
          </button>
        }
      />

      <div className="admin-kpi-grid">
        <AdminKpiCard
          label={t("payments")}
          value={payments.length}
          trend={tf("shownCount", { n: payments.length })}
          tone="accent"
        />
        <AdminKpiCard
          label={t("awaitingConfirmation")}
          value={stats.awaiting}
          trend={t("needsAction")}
          tone="warning"
          trendUp={false}
        />
        <AdminKpiCard
          label={t("restaurantPayments")}
          value={stats.restaurant}
          trend={`${t("navGrocery")} ${stats.grocery} · ${t("navCatering")} ${stats.catering}`}
          tone="restaurant"
        />
        <AdminKpiCard
          label={t("totalAmount")}
          value={formatMoney(stats.total)}
          trend={tf("paidCount", { n: stats.paid })}
          tone="default"
        />
      </div>

      <AdminPanel title={t("filter")} badge={tf("shownCount", { n: payments.length })}>
        <div className="admin-panel__body-pad">
          <div className="admin-order-filters">
            <div className="admin-order-filters__search">
              <input
                type="search"
                className="admin-crud-form__input"
                placeholder={t("searchPayments")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label={t("searchPaymentsAria")}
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

          <div className="admin-order-status-chips" role="group" aria-label={t("filterPaymentStatusAria")}>
            {STATUS_FILTERS.map((status) => (
              <button
                key={status || "all"}
                type="button"
                className={`admin-order-status-chip${filter === status ? " is-active" : ""}`}
                onClick={() => setFilter(status)}
              >
                {filterLabel(status)}
              </button>
            ))}
          </div>
        </div>
      </AdminPanel>

      {error && <p className="admin-error">{error}</p>}

      {loading ? (
        <AdminPanel title={t("paymentsList")}>
          <AdminLoading label={t("loadingPayments")} />
        </AdminPanel>
      ) : payments.length === 0 ? (
        <AdminPanel title={t("paymentsList")}>
          <div className="admin-order-empty">
            <span aria-hidden>💳</span>
            <p>
              {filter === "AWAITING_CONFIRMATION" && !search
                ? t("noPaymentsPending")
                : t("noPaymentsMatch")}
            </p>
          </div>
        </AdminPanel>
      ) : (
        <div className="admin-payments-sections">
          <AdminPanel
            title={t("restaurantPayments")}
            badge={tf("shownCount", { n: restaurantPayments.length })}
            className="admin-payments-section admin-payments-section--restaurant"
          >
            {restaurantPayments.length === 0 ? (
              <div className="admin-order-empty admin-order-empty--section">
                <span aria-hidden>🍽️</span>
                <p>{t("noRestaurantPayments")}</p>
              </div>
            ) : (
              <PaymentList
                items={restaurantPayments}
                busyId={busyId}
                locale={locale}
                t={t}
                onSelect={setSelected}
                onConfirm={confirmPayment}
              />
            )}
          </AdminPanel>

          <AdminPanel
            title={t("groceryPayments")}
            badge={tf("shownCount", { n: groceryPayments.length })}
            className="admin-payments-section admin-payments-section--grocery"
          >
            {groceryPayments.length === 0 ? (
              <div className="admin-order-empty admin-order-empty--section">
                <span aria-hidden>🛒</span>
                <p>{t("noGroceryPayments")}</p>
              </div>
            ) : (
              <PaymentList
                items={groceryPayments}
                busyId={busyId}
                locale={locale}
                t={t}
                onSelect={setSelected}
                onConfirm={confirmPayment}
              />
            )}
          </AdminPanel>

          <AdminPanel
            title={t("cateringPayments")}
            badge={tf("shownCount", { n: cateringPayments.length })}
            className="admin-payments-section admin-payments-section--catering"
          >
            {cateringPayments.length === 0 ? (
              <div className="admin-order-empty admin-order-empty--section">
                <span aria-hidden>🍱</span>
                <p>{t("noCateringPayments")}</p>
              </div>
            ) : (
              <PaymentList
                items={cateringPayments}
                busyId={busyId}
                locale={locale}
                t={t}
                onSelect={setSelected}
                onConfirm={confirmPayment}
              />
            )}
          </AdminPanel>
        </div>
      )}

      {selected ? (
        <div className="admin-modal-overlay admin-modal-overlay--spacious" onClick={() => setSelected(null)}>
          <div
            className="admin-modal admin-modal--catalog admin-modal--payment-detail"
            role="dialog"
            aria-modal="true"
            data-testid="admin-payment-detail-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="admin-modal__head">
              <div className="admin-payment-detail__head">
                <span className="admin-payment-detail__icon" aria-hidden>
                  💳
                </span>
                <div>
                  <h2>{t("paymentDetails")}</h2>
                  <p className="admin-modal__sub">
                    {paymentRef(selected.id)} · {formatPaymentDate(selected.createdAt, locale)}
                  </p>
                </div>
                <span
                  className={`admin-payment-status-pill admin-payment-status-pill--${statusPillClass(selected.status)}`}
                >
                  {paymentStatusLabel(locale, selected.status)}
                </span>
              </div>
            </header>

            <div className="admin-payment-detail">
              <section className="admin-order-detail__section">
                <h3 className="admin-form-section__title">{t("reference")}</h3>
                {selected.reference ? (
                  <code className="admin-payment-ref admin-payment-ref--hero">
                    {selected.reference}
                  </code>
                ) : (
                  <p className="admin-crud-form__hint">{t("noReference")}</p>
                )}
              </section>

              <section className="admin-order-detail__section" data-testid="payment-customer-details">
                <h3 className="admin-form-section__title">{t("customer")}</h3>
                <AdminUserCell name={selected.user.name} phone={selected.user.phone} />
                <dl className="admin-detail-kv" style={{ marginTop: "0.65rem" }}>
                  <dt>{t("phone")}</dt>
                  <dd>{selected.user.phone}</dd>
                  {selected.user.email ? (
                    <>
                      <dt>{t("emailLabel")}</dt>
                      <dd>{selected.user.email}</dd>
                    </>
                  ) : null}
                </dl>
              </section>

              <section className="admin-order-detail__section">
                <h3 className="admin-form-section__title">{t("paymentInfo")}</h3>
                <dl className="admin-detail-kv" data-testid="payment-details-info">
                  <dt>{t("amount")}</dt>
                  <dd>
                    <strong>{formatMoney(selected.amount)}</strong>
                  </dd>
                  <dt>{t("status")}</dt>
                  <dd>{paymentStatusLabel(locale, selected.status)}</dd>
                  <dt>{t("paymentMethod")}</dt>
                  <dd>{paymentMethodLabel(selected.method)}</dd>
                  {selected.provider ? (
                    <>
                      <dt>{t("providerLabel")}</dt>
                      <dd>{selected.provider}</dd>
                    </>
                  ) : null}
                  {selected.providerReference ? (
                    <>
                      <dt>{t("providerReference")}</dt>
                      <dd>
                        <code className="admin-payment-ref">{selected.providerReference}</code>
                      </dd>
                    </>
                  ) : null}
                  <dt>{t("payerPhone")}</dt>
                  <dd>{selected.payerPhone ?? "—"}</dd>
                  <dt>{t("paidAt")}</dt>
                  <dd>{formatTimestamp(selected.paidAt, locale)}</dd>
                  {selected.failureReason ? (
                    <>
                      <dt>{t("failureReason")}</dt>
                      <dd>{selected.failureReason}</dd>
                    </>
                  ) : null}
                  <dt>{t("createdAtLabel")}</dt>
                  <dd>{formatTimestamp(selected.createdAt, locale)}</dd>
                  <dt>{t("updatedAtLabel")}</dt>
                  <dd>{formatTimestamp(selected.updatedAt, locale)}</dd>
                  <dt>{t("paymentId")}</dt>
                  <dd>
                    <code className="admin-payment-ref">{selected.id}</code>
                  </dd>
                </dl>
              </section>

              <section className="admin-order-detail__section">
                <h3 className="admin-form-section__title">{t("linkedOrder")}</h3>
                <div className="admin-payment-detail__order-box" data-testid="payment-linked-order">
                  <div className="admin-payment-detail__order-row">
                    <span>{t("order")}</span>
                    <strong>{orderRef(selected.order.id)}</strong>
                  </div>
                  <div className="admin-payment-detail__order-row">
                    <span>{t("orderIdLabel")}</span>
                    <code className="admin-payment-ref">{selected.order.id}</code>
                  </div>
                  <div className="admin-payment-detail__order-row">
                    <span>{t("module")}</span>
                    <StatusBadge status={selected.order.module} />
                  </div>
                  {selected.order.status ? (
                    <div className="admin-payment-detail__order-row">
                      <span>{t("status")}</span>
                      <strong>{orderStatusLabel(locale, selected.order.status)}</strong>
                    </div>
                  ) : null}
                  <div className="admin-payment-detail__order-row">
                    <span>{t("order")} {t("total")}</span>
                    <strong>{formatMoney(selected.order.total)}</strong>
                  </div>
                  {selected.order.subtotal != null ? (
                    <div className="admin-payment-detail__order-row">
                      <span>{t("subtotal")}</span>
                      <span>{formatMoney(selected.order.subtotal)}</span>
                    </div>
                  ) : null}
                  {selected.order.deliveryFee != null ? (
                    <div className="admin-payment-detail__order-row">
                      <span>{t("deliveryFee")}</span>
                      <span>{formatMoney(selected.order.deliveryFee)}</span>
                    </div>
                  ) : null}
                  {selected.order.paymentTiming ? (
                    <div className="admin-payment-detail__order-row">
                      <span>{t("paymentTimingLabel")}</span>
                      <span>{paymentTimingLabel(selected.order.paymentTiming, locale)}</span>
                    </div>
                  ) : null}
                  {selected.order.channel ? (
                    <div className="admin-payment-detail__order-row">
                      <span>{t("channel")}</span>
                      <span>{selected.order.channel}</span>
                    </div>
                  ) : null}
                  {selected.order.orderType ? (
                    <div className="admin-payment-detail__order-row">
                      <span>{t("orderTypeField")}</span>
                      <span>{selected.order.orderType.replace(/_/g, " ")}</span>
                    </div>
                  ) : null}
                  <div className="admin-payment-detail__order-row">
                    <span>{t("deliveryAddress")}</span>
                    <span>{selected.order.address ?? t("noAddress")}</span>
                  </div>
                  {selected.order.note ? (
                    <div className="admin-payment-detail__order-row">
                      <span>{t("notesLabel")}</span>
                      <span>{selected.order.note}</span>
                    </div>
                  ) : null}
                  {selected.order.createdAt ? (
                    <div className="admin-payment-detail__order-row">
                      <span>{t("createdAtLabel")}</span>
                      <span>{formatTimestamp(selected.order.createdAt, locale)}</span>
                    </div>
                  ) : null}
                  {selected.order.submittedAt ? (
                    <div className="admin-payment-detail__order-row">
                      <span>{t("submittedAtLabel")}</span>
                      <span>{formatTimestamp(selected.order.submittedAt, locale)}</span>
                    </div>
                  ) : null}
                  {selected.order.scheduledFor ? (
                    <div className="admin-payment-detail__order-row">
                      <span>{t("scheduledForLabel")}</span>
                      <span>{formatTimestamp(selected.order.scheduledFor, locale)}</span>
                    </div>
                  ) : null}
                  {selected.order.subscription || selected.order.subscriptionId ? (
                    <>
                      <div className="admin-payment-detail__order-row">
                        <span>{t("linkedSubscription")}</span>
                        <strong>
                          {selected.order.subscription?.package?.name ??
                            selected.order.subscription?.id ??
                            selected.order.subscriptionId}
                        </strong>
                      </div>
                      {selected.order.subscription?.status ? (
                        <div className="admin-payment-detail__order-row">
                          <span>{t("status")}</span>
                          <StatusBadge status={selected.order.subscription.status} />
                        </div>
                      ) : null}
                      {selected.order.subscription?.frequency ? (
                        <div className="admin-payment-detail__order-row">
                          <span>{t("frequency")}</span>
                          <span>
                            {frequencyLabel(selected.order.subscription.frequency, locale)}
                          </span>
                        </div>
                      ) : null}
                    </>
                  ) : null}
                </div>

                {selected.order.items && selected.order.items.length > 0 ? (
                  <>
                    <h3 className="admin-form-section__title" style={{ marginTop: "1rem" }}>
                      {t("itemsInOrder")}
                    </h3>
                    <ul className="admin-order-detail__items" data-testid="payment-order-items">
                      {selected.order.items.map((item, idx) => (
                        <li key={`${item.name}-${idx}`}>
                          <span className="admin-order-detail__item-icon" aria-hidden>
                            {moduleIcon(selected.order.module)}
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
                            <span className="admin-order-detail__item-total">
                              {formatMoney(lineTotal(item))}
                            </span>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
              </section>

              {selected.status === "AWAITING_CONFIRMATION" ? (
                <div className="admin-payment-card__alert">
                  <span aria-hidden>⏳</span>
                  {selectedPayOnDelivery ? t("payOnDeliveryAwaiting") : t("needsAction")}
                </div>
              ) : null}

              <footer className="admin-payment-detail__foot">
                <div className="admin-payment-detail__total">
                  <span>{t("amount")}</span>
                  <strong>{formatMoney(selected.amount)}</strong>
                </div>
                <div className="admin-payment-detail__actions">
                  {selected.status === "AWAITING_CONFIRMATION" ? (
                    <>
                      <button
                        type="button"
                        className="admin-btn"
                        disabled={busyId === selected.id}
                        onClick={() => confirmPayment(selected.id, "confirm")}
                      >
                        {t("confirm")}
                      </button>
                      <button
                        type="button"
                        className="admin-btn danger"
                        disabled={busyId === selected.id}
                        onClick={() => confirmPayment(selected.id, "reject")}
                      >
                        {t("reject")}
                      </button>
                    </>
                  ) : null}
                  <Link
                    href={`/admin/orders?module=${selected.order.module}&q=${selected.order.id.slice(-6)}`}
                    className="admin-btn secondary"
                  >
                    {t("viewOrderDetails")}
                  </Link>
                  <button
                    type="button"
                    className="admin-btn secondary"
                    onClick={() => setSelected(null)}
                    data-testid="payment-detail-close"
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
