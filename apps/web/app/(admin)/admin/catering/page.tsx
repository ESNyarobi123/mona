"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { apiGet, apiPatch, apiPost } from "../../../../lib/admin-api";
import { formatMoney } from "../../../../lib/format";
import { AdminPageHeader } from "../../../../components/admin/AdminPageHeader";
import { AdminLoading } from "../../../../components/admin/dashboard/AdminLoading";
import { AdminPanel } from "../../../../components/admin/dashboard/AdminPanel";
import { StatusBadge } from "../../../../components/admin/StatusBadge";
import { useAdminLocale } from "../../../../components/admin/AdminLocaleProvider";

type CateringRequest = {
  id: string;
  kind: "PACKAGE" | "CUSTOM_QUOTE";
  eventType: string;
  eventAt: string;
  location: string;
  guestCount: number;
  specialRequirements: string | null;
  status: string;
  quotedPrice: string | number | null;
  pricePerHead: string | number | null;
  adminNote: string | null;
  cancellationReason: string | null;
  orderId: string | null;
  package?: { nameEn: string; nameSw: string } | null;
  user: { name: string | null; phone: string };
};

type ListResponse = { items: CateringRequest[] };

const STATUS_OPTIONS = ["PENDING", "QUOTED", "CONFIRMED", "PREPARING", "COMPLETED", "REJECTED", "CANCELLED"] as const;

const NEXT_STATUS: Record<string, string[]> = {
  PENDING: ["REJECTED", "CANCELLED"],
  QUOTED: ["REJECTED", "CANCELLED"],
  CONFIRMED: ["PREPARING", "CANCELLED"],
  PREPARING: ["COMPLETED", "CANCELLED"],
};

export default function AdminCateringPage() {
  const { t, locale } = useAdminLocale();
  const [rows, setRows] = useState<CateringRequest[]>([]);
  const [status, setStatus] = useState("");
  const [kind, setKind] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [quoteDraft, setQuoteDraft] = useState<Record<string, string>>({});
  const [rejectTarget, setRejectTarget] = useState<CateringRequest | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [rejectError, setRejectError] = useState("");

  function load() {
    setLoading(true);
    const params = new URLSearchParams();
    if (status) params.set("status", status);
    if (kind) params.set("kind", kind);
    const q = params.toString() ? `?${params}` : "";
    apiGet<ListResponse>(`/api/catering/requests${q}`)
      .then((data) => setRows(data.items))
      .catch((e) => setError(e instanceof Error ? e.message : t("error")))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    load();
  }, [status, kind]);

  async function sendPrice(id: string) {
    const raw = quoteDraft[id];
    const quotedPrice = Number(raw);
    if (!raw || !Number.isFinite(quotedPrice) || quotedPrice <= 0) {
      setError(t("socialOrderPriceRequired"));
      return;
    }
    setBusyId(id);
    setError("");
    setSuccess("");
    try {
      const result = await apiPost<CateringRequest & { priceLabel?: string }>(
        `/api/catering/requests/${id}/send-quote`,
        { quotedPrice }
      );
      setSuccess(
        t("socialOrderPriceSent")
          .replace("{price}", result.priceLabel ?? formatMoney(quotedPrice))
          .replace("{phone}", result.user.phone)
      );
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("error"));
    } finally {
      setBusyId(null);
    }
  }

  async function updateStatus(id: string, next: string) {
    setBusyId(id);
    setError("");
    setSuccess("");
    try {
      await apiPatch(`/api/catering/requests/${id}`, { status: next });
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("error"));
    } finally {
      setBusyId(null);
    }
  }

  function openReject(row: CateringRequest) {
    setRejectTarget(row);
    setRejectReason("");
    setRejectError("");
    setError("");
    setSuccess("");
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
      setRejectError(t("cateringRejectReasonRequired"));
      return;
    }
    setBusyId(rejectTarget.id);
    setRejectError("");
    setSuccess("");
    setError("");
    try {
      await apiPatch(`/api/catering/requests/${rejectTarget.id}`, {
        status: "REJECTED",
        adminNote: reason,
      });
      setRejectTarget(null);
      setRejectReason("");
      setSuccess(t("cateringRejected"));
      load();
    } catch (e) {
      setRejectError(e instanceof Error ? e.message : t("error"));
    } finally {
      setBusyId(null);
    }
  }

  async function hardDelete(row: CateringRequest) {
    if (!window.confirm(t("cateringDeleteConfirm"))) return;
    setBusyId(row.id);
    setError("");
    setSuccess("");
    try {
      await apiPost(`/api/catering/requests/${row.id}/delete`, {});
      setSuccess(t("cateringDeleted"));
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("error"));
    } finally {
      setBusyId(null);
    }
  }

  function formatWhen(iso: string) {
    return new Date(iso).toLocaleString(locale === "sw" ? "sw-TZ" : "en-GB", {
      timeZone: "Africa/Dar_es_Salaam",
      dateStyle: "medium",
      timeStyle: "short",
    });
  }

  function statusLabel(statusValue: string) {
    return statusValue.replaceAll("_", " ");
  }

  return (
    <div className="admin-dash">
      <AdminPageHeader
        title={t("navCatering")}
        actions={
          <>
            <Link href="/admin/catering/packages" className="admin-btn secondary sm">
              {t("packages")}
            </Link>
            <select className="admin-input" value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">{t("cateringKindAll")}</option>
              <option value="PACKAGE">{t("cateringKindPackage")}</option>
              <option value="CUSTOM_QUOTE">{t("cateringKindQuote")}</option>
            </select>
            <select className="admin-input" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">{t("allStatuses")}</option>
              {STATUS_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {statusLabel(s)}
                </option>
              ))}
            </select>
          </>
        }
      />
      <p className="admin-lead">{t("cateringAdminDesc")}</p>
      {error ? <p className="admin-error">{error}</p> : null}
      {success ? <p className="admin-success">{success}</p> : null}
      {loading ? <AdminLoading label={t("loading")} /> : null}

      {!loading ? (
        <AdminPanel title={t("navCatering")} badge={`${rows.length}`}>
          {rows.length === 0 ? (
            <p className="admin-empty">{t("cateringEmpty")}</p>
          ) : (
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>{t("customer")}</th>
                    <th>{t("kind")}</th>
                    <th>{t("date")}</th>
                    <th>{t("status")}</th>
                    <th>{t("amount")}</th>
                    <th>{t("actions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const canQuote = row.kind === "CUSTOM_QUOTE" && (row.status === "PENDING" || row.status === "QUOTED");
                    const terminal = row.status === "REJECTED" || row.status === "CANCELLED";
                    const label = row.package
                      ? locale === "sw"
                        ? row.package.nameSw
                        : row.package.nameEn
                      : `${row.kind} · ${row.eventType}`;
                    return (
                      <tr key={row.id} data-request-id={row.id}>
                        <td>
                          <strong>{row.user.name ?? "—"}</strong>
                          <br />
                          <small>{row.user.phone}</small>
                        </td>
                        <td>
                          <strong>{label}</strong>
                          <br />
                          <small>
                            {row.guestCount} guests · {row.location}
                          </small>
                          {row.specialRequirements ? (
                            <>
                              <br />
                              <small>{row.specialRequirements}</small>
                            </>
                          ) : null}
                          {row.status === "REJECTED" && row.adminNote ? (
                            <>
                              <br />
                              <small data-testid="catering-reject-reason-display">
                                {t("cateringReasonShort")}: {row.adminNote}
                              </small>
                            </>
                          ) : null}
                          {row.status === "CANCELLED" && row.cancellationReason ? (
                            <>
                              <br />
                              <small data-testid="catering-cancel-reason-display">
                                {t("cateringCancelReasonShort")}: {row.cancellationReason}
                              </small>
                            </>
                          ) : null}
                        </td>
                        <td>{formatWhen(row.eventAt)}</td>
                        <td>
                          <StatusBadge status={row.status} />
                          {row.orderId ? (
                            <>
                              <br />
                              <Link className="admin-link" href={`/pay/${row.orderId}`} target="_blank">
                                {t("socialOrderPayLink")}
                              </Link>
                            </>
                          ) : null}
                        </td>
                        <td>
                          {canQuote && row.kind === "CUSTOM_QUOTE" ? (
                            <input
                              className="admin-input"
                              style={{ width: "8rem" }}
                              type="number"
                              min={1}
                              placeholder="850000"
                              value={
                                quoteDraft[row.id] ??
                                (row.quotedPrice != null ? String(Number(row.quotedPrice)) : "")
                              }
                              onChange={(e) =>
                                setQuoteDraft((prev) => ({ ...prev, [row.id]: e.target.value }))
                              }
                            />
                          ) : row.quotedPrice != null ? (
                            formatMoney(Number(row.quotedPrice))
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
                                onClick={() => sendPrice(row.id)}
                                data-testid="catering-send-price"
                              >
                                {t("socialOrderSendPrice")}
                              </button>
                            ) : null}
                            {(NEXT_STATUS[row.status] ?? []).map((next) => (
                                <button
                                  key={next}
                                  type="button"
                                  className={`admin-btn sm ${next === "REJECTED" ? "danger" : "secondary"}`}
                                  disabled={busyId === row.id}
                                  data-testid={
                                    next === "REJECTED"
                                      ? "catering-reject"
                                      : next === "CANCELLED"
                                        ? "catering-cancel-status"
                                        : undefined
                                  }
                                  onClick={() =>
                                    next === "REJECTED" ? openReject(row) : updateStatus(row.id, next)
                                  }
                                >
                                  {statusLabel(next)}
                                </button>
                              ))}
                            {terminal ? (
                              <button
                                type="button"
                                className="admin-btn sm danger"
                                disabled={busyId === row.id}
                                onClick={() => hardDelete(row)}
                                data-testid="catering-hard-delete"
                              >
                                {t("cateringDeletePermanently")}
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
          )}
        </AdminPanel>
      ) : null}

      {rejectTarget ? (
        <div className="admin-modal-overlay" onClick={closeReject}>
          <div
            className="admin-modal admin-modal--wide"
            role="dialog"
            aria-modal="true"
            aria-labelledby="catering-reject-title"
            data-testid="catering-reject-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="admin-modal__head">
              <div>
                <h2 id="catering-reject-title">{t("cateringRejectTitle")}</h2>
                <p className="admin-modal__sub">
                  {rejectTarget.kind} · {rejectTarget.user.name?.trim() || rejectTarget.user.phone}
                </p>
              </div>
            </header>

            <div className="admin-order-detail">
              <p className="admin-crud-form__hint">{t("cateringRejectDesc")}</p>

              <div className="admin-crud-form__field admin-crud-form__field--full">
                <label className="admin-crud-form__label" htmlFor="catering-reject-reason">
                  {t("cateringRejectReasonLabel")}
                </label>
                <textarea
                  id="catering-reject-reason"
                  className="admin-crud-form__input admin-crud-form__textarea"
                  rows={4}
                  value={rejectReason}
                  onChange={(e) => {
                    setRejectReason(e.target.value);
                    if (rejectError) setRejectError("");
                  }}
                  placeholder={t("cateringRejectReasonPlaceholder")}
                  aria-required="true"
                  required
                  data-testid="catering-reject-reason"
                />
              </div>

              {rejectError ? (
                <p className="admin-error" data-testid="catering-reject-error">
                  {rejectError}
                </p>
              ) : null}

              <div className="admin-order-detail__actions" style={{ marginTop: "1rem" }}>
                <button
                  type="button"
                  className="admin-btn danger"
                  disabled={busyId === rejectTarget.id}
                  onClick={submitReject}
                  data-testid="catering-reject-confirm"
                >
                  {t("cateringRejectConfirm")}
                </button>
                <button
                  type="button"
                  className="admin-btn secondary"
                  disabled={busyId === rejectTarget.id}
                  onClick={closeReject}
                  data-testid="catering-reject-cancel"
                >
                  {t("cateringRejectCancel")}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
