"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { apiGet, apiPatch, apiPost } from "../../../../../lib/admin-api";
import { formatMoney } from "../../../../../lib/format";
import { AdminPageHeader } from "../../../../../components/admin/AdminPageHeader";
import { AdminLoading } from "../../../../../components/admin/dashboard/AdminLoading";
import { AdminPanel } from "../../../../../components/admin/dashboard/AdminPanel";
import { StatusBadge } from "../../../../../components/admin/StatusBadge";
import { useAdminLocale } from "../../../../../components/admin/AdminLocaleProvider";

type SocialOrder = {
  id: string;
  dishName: string;
  specialRequirements: string | null;
  requestedFor: string;
  mealSlot: string | null;
  status: string;
  quotedPrice: string | number | null;
  itemsCost: string | number | null;
  surcharge: string | number | null;
  deliveryFee: string | number | null;
  adminNote: string | null;
  address: string | null;
  orderId: string | null;
  user: { name: string | null; phone: string };
};

type QuoteDraft = {
  itemsCost: string;
  surcharge: string;
  deliveryFee: string;
  adminNote: string;
};

type ListResponse = {
  items: SocialOrder[];
  meta: { total: number; page: number; limit: number; totalPages: number };
};

const NEXT_STATUS: Record<string, string[]> = {
  PENDING: ["REJECTED", "CANCELLED"],
  QUOTED: ["REJECTED", "CANCELLED"],
  PREPARING: ["READY", "CANCELLED"],
  READY: ["COMPLETED"],
};

export default function AdminSocialOrdersPage() {
  const { t, locale } = useAdminLocale();
  const [rows, setRows] = useState<SocialOrder[]>([]);
  const [status, setStatus] = useState("PENDING");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [quoteDraft, setQuoteDraft] = useState<Record<string, Partial<QuoteDraft>>>({});
  const [rejectTarget, setRejectTarget] = useState<SocialOrder | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [rejectError, setRejectError] = useState("");

  function load() {
    setLoading(true);
    const q = status ? `?status=${status}` : "";
    apiGet<ListResponse>(`/api/restaurant/social-orders${q}`)
      .then((data) => setRows(data.items))
      .catch((e) => setError(e instanceof Error ? e.message : t("error")))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    load();
  }, [status]);

  function quoteDraftFor(row: SocialOrder): QuoteDraft {
    const draft = quoteDraft[row.id] ?? {};
    return {
      itemsCost:
        draft.itemsCost ??
        (row.itemsCost != null
          ? String(Number(row.itemsCost))
          : row.quotedPrice != null
            ? String(Number(row.quotedPrice))
            : ""),
      surcharge:
        draft.surcharge ?? (row.surcharge != null ? String(Number(row.surcharge)) : "0"),
      deliveryFee:
        draft.deliveryFee ?? (row.deliveryFee != null ? String(Number(row.deliveryFee)) : "0"),
      adminNote: draft.adminNote ?? "",
    };
  }

  function setDraftField(id: string, field: keyof QuoteDraft, value: string) {
    setQuoteDraft((prev) => ({
      ...prev,
      [id]: { ...(prev[id] ?? {}), [field]: value },
    }));
  }

  async function sendPrice(row: SocialOrder) {
    const draft = quoteDraftFor(row);
    const itemsCost = Number(draft.itemsCost);
    const surcharge = draft.surcharge.trim() === "" ? 0 : Number(draft.surcharge);
    const deliveryFee = draft.deliveryFee.trim() === "" ? 0 : Number(draft.deliveryFee);
    if (
      draft.itemsCost.trim() === "" ||
      !Number.isFinite(itemsCost) ||
      itemsCost < 0 ||
      !Number.isFinite(surcharge) ||
      surcharge < 0 ||
      !Number.isFinite(deliveryFee) ||
      deliveryFee < 0
    ) {
      setError(t("socialOrderQuoteInvalidAmounts"));
      return;
    }
    const total = Math.round(itemsCost) + Math.round(surcharge) + Math.round(deliveryFee);
    if (total <= 0) {
      setError(t("socialOrderPriceRequired"));
      return;
    }

    setBusyId(row.id);
    setError("");
    setSuccess("");
    try {
      const result = await apiPost<SocialOrder & { payPath?: string; priceLabel?: string }>(
        `/api/restaurant/social-orders/${row.id}/send-quote`,
        {
          itemsCost: Math.round(itemsCost),
          surcharge: Math.round(surcharge),
          deliveryFee: Math.round(deliveryFee),
          adminNote: draft.adminNote.trim() || undefined,
        }
      );
      setSuccess(
        t("socialOrderPriceSent")
          .replace("{price}", result.priceLabel ?? formatMoney(total))
          .replace("{phone}", result.user.phone)
      );
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("error"));
    } finally {
      setBusyId(null);
    }
  }

  async function updateStatus(id: string, next: string, adminNote?: string): Promise<string | null> {
    setBusyId(id);
    setError("");
    try {
      await apiPatch(`/api/restaurant/social-orders/${id}`, {
        status: next,
        ...(adminNote !== undefined ? { adminNote } : {}),
      });
      load();
      return null;
    } catch (e) {
      const message = e instanceof Error ? e.message : t("error");
      setError(message);
      return message;
    } finally {
      setBusyId(null);
    }
  }

  function openReject(row: SocialOrder) {
    setRejectTarget(row);
    setRejectReason("");
    setRejectError("");
    setError("");
  }

  function closeReject() {
    if (busyId) return;
    setRejectTarget(null);
    setRejectReason("");
    setRejectError("");
  }

  async function submitReject() {
    if (!rejectTarget) return;
    const reason = rejectReason.trim();
    if (!reason) {
      setRejectError(t("socialOrderRejectReasonRequired"));
      return;
    }
    setRejectError("");
    setSuccess("");
    const failure = await updateStatus(rejectTarget.id, "REJECTED", reason);
    if (!failure) {
      setSuccess(t("socialOrderRejected"));
      setRejectTarget(null);
      setRejectReason("");
    } else {
      setRejectError(failure);
    }
  }

  function formatWhen(iso: string) {
    return new Date(iso).toLocaleString(locale === "sw" ? "sw-TZ" : "en-GB", {
      timeZone: "Africa/Dar_es_Salaam",
      dateStyle: "medium",
      timeStyle: "short",
    });
  }

  return (
    <div className="admin-dash">
      <AdminPageHeader
        title={t("socialOrders")}
        actions={
          <select
            className="admin-input"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            aria-label={t("status")}
          >
            <option value="">{t("allStatuses")}</option>
            {["PENDING", "QUOTED", "PREPARING", "READY", "COMPLETED", "REJECTED", "CANCELLED"].map(
              (s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              )
            )}
          </select>
        }
      />

      <p className="admin-lead">{t("socialOrdersDesc")}</p>

      {error ? <p className="admin-error">{error}</p> : null}
      {success ? <p className="admin-success">{success}</p> : null}
      {loading ? <AdminLoading label={t("loading")} /> : null}

      {!loading ? (
        <AdminPanel title={t("socialOrders")} badge={`${rows.length}`}>
          {rows.length === 0 ? (
            <p className="admin-empty">{t("socialOrdersEmpty")}</p>
          ) : (
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>{t("customer")}</th>
                    <th>{t("customOrderDish")}</th>
                    <th>{t("customOrderReceive")}</th>
                    <th>{t("status")}</th>
                    <th>{t("customOrderQuote")}</th>
                    <th>{t("actions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const canQuote = row.status === "PENDING" || row.status === "QUOTED";
                    return (
                      <tr key={row.id}>
                        <td>
                          <strong>{row.user.name ?? "—"}</strong>
                          <br />
                          <small>{row.user.phone}</small>
                        </td>
                        <td>
                          <strong>{row.dishName}</strong>
                          {row.specialRequirements ? (
                            <>
                              <br />
                              <small>{row.specialRequirements}</small>
                            </>
                          ) : null}
                          {row.address ? (
                            <>
                              <br />
                              <small>{row.address}</small>
                            </>
                          ) : null}
                        </td>
                        <td>
                          {formatWhen(row.requestedFor)}
                          {row.mealSlot ? (
                            <>
                              <br />
                              <small>{row.mealSlot}</small>
                            </>
                          ) : null}
                        </td>
                        <td>
                          <StatusBadge status={row.status} />
                          {row.status === "REJECTED" && row.adminNote ? (
                            <>
                              <br />
                              <small data-testid="social-order-reject-reason-display">
                                {t("socialOrderReasonShort")}: {row.adminNote}
                              </small>
                            </>
                          ) : null}
                          {row.orderId ? (
                            <>
                              <br />
                              <Link href={`/admin/orders?q=${row.orderId}`} className="admin-link">
                                {t("orders")} →
                              </Link>
                            </>
                          ) : null}
                        </td>
                        <td>
                          {canQuote ? (
                            <div style={{ display: "grid", gap: "0.35rem" }}>
                              <label className="admin-crud-form__label" htmlFor={`so-items-${row.id}`}>
                                {t("socialOrderQuoteItemsCost")}
                                <input
                                  id={`so-items-${row.id}`}
                                  className="admin-input"
                                  style={{ width: "8rem" }}
                                  type="number"
                                  min={0}
                                  step={500}
                                  placeholder="18500"
                                  value={quoteDraftFor(row).itemsCost}
                                  onChange={(e) =>
                                    setDraftField(row.id, "itemsCost", e.target.value)
                                  }
                                  aria-label={t("socialOrderQuoteItemsCost")}
                                  data-testid="social-order-items-cost"
                                />
                              </label>
                              <label
                                className="admin-crud-form__label"
                                htmlFor={`so-surcharge-${row.id}`}
                              >
                                {t("socialOrderQuoteSurcharge")}
                                <input
                                  id={`so-surcharge-${row.id}`}
                                  className="admin-input"
                                  style={{ width: "8rem" }}
                                  type="number"
                                  min={0}
                                  step={500}
                                  placeholder="0"
                                  value={quoteDraftFor(row).surcharge}
                                  onChange={(e) =>
                                    setDraftField(row.id, "surcharge", e.target.value)
                                  }
                                  aria-label={t("socialOrderQuoteSurcharge")}
                                  data-testid="social-order-surcharge"
                                />
                              </label>
                              <label
                                className="admin-crud-form__label"
                                htmlFor={`so-delivery-${row.id}`}
                              >
                                {t("socialOrderQuoteDeliveryFee")}
                                <input
                                  id={`so-delivery-${row.id}`}
                                  className="admin-input"
                                  style={{ width: "8rem" }}
                                  type="number"
                                  min={0}
                                  step={500}
                                  placeholder="0"
                                  value={quoteDraftFor(row).deliveryFee}
                                  onChange={(e) =>
                                    setDraftField(row.id, "deliveryFee", e.target.value)
                                  }
                                  aria-label={t("socialOrderQuoteDeliveryFee")}
                                  data-testid="social-order-delivery-fee"
                                />
                              </label>
                              <label
                                className="admin-crud-form__label"
                                htmlFor={`so-note-${row.id}`}
                              >
                                {t("socialOrderQuoteNote")}
                                <input
                                  id={`so-note-${row.id}`}
                                  className="admin-input"
                                  style={{ width: "10rem" }}
                                  type="text"
                                  value={quoteDraftFor(row).adminNote}
                                  onChange={(e) =>
                                    setDraftField(row.id, "adminNote", e.target.value)
                                  }
                                  placeholder={t("socialOrderQuoteNotePlaceholder")}
                                  aria-label={t("socialOrderQuoteNote")}
                                  data-testid="social-order-admin-note"
                                />
                              </label>
                              <small data-testid="social-order-quote-total">
                                {t("socialOrderQuoteTotal")}:{" "}
                                {formatMoney(
                                  Math.max(
                                    0,
                                    (Number(quoteDraftFor(row).itemsCost) || 0) +
                                      (Number(quoteDraftFor(row).surcharge) || 0) +
                                      (Number(quoteDraftFor(row).deliveryFee) || 0)
                                  )
                                )}
                              </small>
                            </div>
                          ) : row.quotedPrice != null ? (
                            <>
                              {formatMoney(Number(row.quotedPrice))}
                              {row.itemsCost != null ? (
                                <>
                                  <br />
                                  <small data-testid="social-order-quote-breakdown">
                                    {t("socialOrderQuoteItemsCost")}:{" "}
                                    {formatMoney(Number(row.itemsCost))} ·{" "}
                                    {t("socialOrderQuoteSurcharge")}:{" "}
                                    {formatMoney(Number(row.surcharge ?? 0))} ·{" "}
                                    {t("socialOrderQuoteDeliveryFee")}:{" "}
                                    {formatMoney(Number(row.deliveryFee ?? 0))}
                                  </small>
                                </>
                              ) : null}
                              {row.adminNote && row.status !== "REJECTED" ? (
                                <>
                                  <br />
                                  <small data-testid="social-order-quote-note">
                                    {row.adminNote}
                                  </small>
                                </>
                              ) : null}
                            </>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td>
                          <div className="admin-inline-actions">
                            {canQuote ? (
                              <button
                                type="button"
                                className="admin-btn sm"
                                disabled={busyId === row.id}
                                onClick={() => sendPrice(row)}
                                data-testid="social-order-send-price"
                              >
                                {t("socialOrderSendPrice")}
                              </button>
                            ) : null}
                            {row.orderId && row.status === "QUOTED" ? (
                              <Link href={`/pay/${row.orderId}`} className="admin-btn sm secondary" target="_blank">
                                {t("socialOrderPayLink")}
                              </Link>
                            ) : null}
                            {(NEXT_STATUS[row.status] ?? []).map((next) => (
                              <button
                                key={next}
                                type="button"
                                className={`admin-btn sm ${next === "REJECTED" ? "danger" : "secondary"}`}
                                disabled={busyId === row.id}
                                data-testid={next === "REJECTED" ? "social-order-reject" : undefined}
                                onClick={() =>
                                  next === "REJECTED" ? openReject(row) : updateStatus(row.id, next)
                                }
                              >
                                {next}
                              </button>
                            ))}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </AdminPanel>
      ) : null}

      {rejectTarget ? (
        <div className="admin-modal-overlay" onClick={closeReject}>
          <div
            className="admin-modal admin-modal--wide"
            role="dialog"
            aria-modal="true"
            aria-labelledby="social-order-reject-title"
            data-testid="social-order-reject-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="admin-modal__head">
              <div>
                <h2 id="social-order-reject-title">{t("socialOrderRejectTitle")}</h2>
                <p className="admin-modal__sub">
                  {rejectTarget.dishName} · {rejectTarget.user.name?.trim() || rejectTarget.user.phone}
                </p>
              </div>
            </header>

            <div className="admin-order-detail">
              <p className="admin-crud-form__hint">{t("socialOrderRejectDesc")}</p>

              <div className="admin-crud-form__field admin-crud-form__field--full">
                <label className="admin-crud-form__label" htmlFor="social-order-reject-reason">
                  {t("socialOrderRejectReasonLabel")}
                </label>
                <textarea
                  id="social-order-reject-reason"
                  className="admin-crud-form__input admin-crud-form__textarea"
                  rows={4}
                  value={rejectReason}
                  onChange={(e) => {
                    setRejectReason(e.target.value);
                    if (rejectError) setRejectError("");
                  }}
                  placeholder={t("socialOrderRejectReasonPlaceholder")}
                  aria-required="true"
                  required
                  data-testid="social-order-reject-reason"
                />
              </div>

              {rejectError ? (
                <p className="admin-error" data-testid="social-order-reject-error">
                  {rejectError}
                </p>
              ) : null}

              <div className="admin-order-detail__actions" style={{ marginTop: "1rem" }}>
                <button
                  type="button"
                  className="admin-btn danger"
                  disabled={busyId === rejectTarget.id}
                  onClick={submitReject}
                  data-testid="social-order-reject-confirm"
                >
                  {t("socialOrderRejectConfirm")}
                </button>
                <button
                  type="button"
                  className="admin-btn secondary"
                  disabled={busyId === rejectTarget.id}
                  onClick={closeReject}
                  data-testid="social-order-reject-cancel"
                >
                  {t("socialOrderRejectCancel")}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
