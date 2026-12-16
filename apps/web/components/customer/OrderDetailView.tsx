"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { apiGet } from "../../lib/admin-api";
import { formatDate, formatMoney } from "../../lib/format";
import { orderStatusLabel, SLOT_I18N, t as translate } from "../../lib/customer-i18n";
import { useAppLocale } from "../providers/AppLocaleProvider";
import { buildOrderTimeline, isOrderActive } from "../../lib/order-timeline";
import { canCustomerPayOrder } from "@monana/utils";

type OrderDetail = {
  id: string;
  module: string;
  status: string;
  subtotal?: string | number;
  deliveryFee?: string | number;
  total: string | number;
  createdAt: string;
  updatedAt: string;
  address?: string | null;
  mealSlot?: string | null;
  note?: string | null;
  paymentTiming?: "PAY_NOW" | "PAY_ON_DELIVERY";
  submittedAt?: string | null;
  payOnDeliveryRejectedAt?: string | null;
  items: { name: string; quantity: string | number; price: string | number }[];
  payment?: { id: string; status: string } | null;
  allowedNextStatuses?: string[];
};

const STATUS_CLASS: Record<string, string> = {
  PENDING: "order-status--pending",
  CONFIRMED: "order-status--confirmed",
  PREPARING: "order-status--preparing",
  ON_THE_WAY: "order-status--delivery",
  DELIVERED: "order-status--done",
  CANCELLED: "order-status--cancelled",
};

export function OrderDetailView() {
  const params = useParams();
  const orderId = typeof params.id === "string" ? params.id : "";
  const { locale, t } = useAppLocale();
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    if (!orderId) return;
    const data = await apiGet<OrderDetail>(`/api/orders/${orderId}`);
    setOrder(data);
  }, [orderId]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    load()
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [load]);

  useEffect(() => {
    if (!order || !isOrderActive(order.status)) return;
    const id = window.setInterval(() => {
      load().catch(() => {});
    }, 30000);
    return () => window.clearInterval(id);
  }, [order?.status, load]);

  async function onRefresh() {
    setRefreshing(true);
    try {
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed");
    } finally {
      setRefreshing(false);
    }
  }

  const timeline = order ? buildOrderTimeline(order.module, order.status, locale) : [];
  const showPayLink =
    order != null &&
    order.paymentTiming !== "PAY_ON_DELIVERY" &&
    canCustomerPayOrder(order);

  const orderSubtotal =
    order != null
      ? Number(
          order.subtotal ??
            order.items.reduce((sum, item) => sum + Number(item.price) * Number(item.quantity), 0)
        )
      : 0;
  const orderDeliveryFee =
    order != null
      ? Number(order.deliveryFee ?? Math.max(0, Number(order.total) - orderSubtotal))
      : 0;
  const orderSurcharge =
    order != null
      ? Math.max(0, Number(order.total) - orderSubtotal - orderDeliveryFee)
      : 0;
  const isSpecialOrder =
    order != null &&
    order.module === "RESTAURANT" &&
    /(^|\n)\s*Special Orders:/.test(order.note ?? "");
  const deliveryIsFree = orderDeliveryFee <= 0;

  return (
    <div className="order-detail-page">
      <header className="order-detail-page__head">
        <Link href="/account" className="order-detail-page__back">
          ← {t("backDashboard")}
        </Link>
        <div className="order-detail-page__title-row">
          <div>
            <p className="order-detail-page__eyebrow">{t("orderDetailEyebrow")}</p>
            <h1>#{orderId.slice(-6).toUpperCase()}</h1>
          </div>
          {order ? (
            <span className={`order-status ${STATUS_CLASS[order.status] ?? ""}`}>
              {orderStatusLabel(locale, order.status)}
            </span>
          ) : null}
        </div>
        {order ? (
          <p className="order-detail-page__meta">
            {formatDate(order.createdAt)} ·{" "}
            {order.module === "RESTAURANT" ? "🍲" : order.module === "CATERING" ? "🍽️" : "🛒"}{" "}
            {order.module}
          </p>
        ) : null}
      </header>

      {loading ? (
        <div className="account-loading account-loading--inline">
          <div className="account-loading__spinner" aria-hidden />
        </div>
      ) : error ? (
        <p className="auth-form__error">{error}</p>
      ) : order ? (
        <>
          {order.status === "CANCELLED" ? (
            <p className="order-detail-page__cancelled">{t("cancelledNote")}</p>
          ) : null}

          <section className="order-detail-card">
            <div className="order-detail-card__head">
              <h2>{t("orderTimeline")}</h2>
              <button
                type="button"
                className="landing-btn landing-btn--ghost landing-btn--sm"
                onClick={onRefresh}
                disabled={refreshing}
              >
                {refreshing ? "…" : t("refreshStatus")}
              </button>
            </div>
            {isOrderActive(order.status) ? (
              <p className="order-detail-page__auto">{t("autoRefresh")}</p>
            ) : null}
            <ol className="order-timeline">
              {timeline.map((step, i) => (
                <li
                  key={step.id}
                  className={`order-timeline__step order-timeline__step--${step.state}`}
                >
                  <span className="order-timeline__dot" aria-hidden />
                  <div className="order-timeline__content">
                    <strong>{step.label}</strong>
                    {step.state === "active" ? (
                      <span className="order-timeline__now">
                        {t("now")}
                      </span>
                    ) : null}
                  </div>
                  {i < timeline.length - 1 ? <span className="order-timeline__line" aria-hidden /> : null}
                </li>
              ))}
            </ol>
          </section>

          {order.mealSlot ? (
            <section className="order-detail-card order-detail-card--compact">
              <h2>{t("orderSlot")}</h2>
              <p>🕐 {SLOT_I18N[order.mealSlot]?.[locale] ?? order.mealSlot}</p>
            </section>
          ) : null}

          {order.address || order.note ? (
            <section className="order-detail-card order-detail-card--compact">
              <h2>{t("orderAddress")}</h2>
              {order.address ? <p>📍 {order.address}</p> : null}
              {order.note ? (
                <p className="order-detail-card__extra">
                  <strong>{t("orderExtraDetails")}:</strong> {order.note}
                </p>
              ) : null}
            </section>
          ) : null}

          <section className="order-detail-card">
            <h2>{t("orderItems")}</h2>
            <ul className="order-detail-items">
              {order.items.map((item, idx) => (
                <li key={idx}>
                  <span>{item.name}</span>
                  <span>×{Number(item.quantity)}</span>
                  <span>{formatMoney(Number(item.price) * Number(item.quantity))}</span>
                </li>
              ))}
            </ul>
            <div
              className="order-detail-summary"
              data-testid={isSpecialOrder ? "order-emergency-breakdown" : undefined}
            >
              <div className="order-detail-summary__row" data-testid="order-breakdown-items">
                <span>{isSpecialOrder ? t("quoteBreakdownItems") : t("subtotal")}</span>
                <strong>{formatMoney(orderSubtotal)}</strong>
              </div>
              {isSpecialOrder ? (
                <div
                  className="order-detail-summary__row"
                  data-testid="order-breakdown-surcharge"
                >
                  <span>{t("quoteBreakdownSurcharge")}</span>
                  <strong>{formatMoney(orderSurcharge)}</strong>
                </div>
              ) : null}
              <div className="order-detail-summary__row" data-testid="order-breakdown-delivery">
                <span>{isSpecialOrder ? t("quoteBreakdownDelivery") : t("deliveryFee")}</span>
                <strong>
                  {deliveryIsFree && !isSpecialOrder
                    ? t("deliveryFree")
                    : formatMoney(orderDeliveryFee)}
                </strong>
              </div>
              <div
                className="order-detail-summary__row order-detail-summary__row--total"
                data-testid="order-breakdown-total"
              >
                <span>{isSpecialOrder ? t("quoteBreakdownTotal") : t("orderTotal")}</span>
                <strong>{formatMoney(order.total)}</strong>
              </div>
            </div>
          </section>

          <section className="order-detail-card order-detail-card--compact">
            <h2>{t("orderPayment")}</h2>
            <p>
              {order.payment
                ? order.payment.status.replace(/_/g, " ")
                : translate(locale, "statusPendingPay")}
            </p>
            {showPayLink ? (
              <Link href={`/pay/${order.id}`} className="landing-btn landing-btn--orange">
                {t("payNow")}
              </Link>
            ) : null}
          </section>
        </>
      ) : null}
    </div>
  );
}
