"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { apiGet, apiPost } from "../../../../lib/admin-api";
import { AdminPageHeader } from "../../../../components/admin/AdminPageHeader";
import { AdminPanel } from "../../../../components/admin/dashboard/AdminPanel";
import { AdminLoading } from "../../../../components/admin/dashboard/AdminLoading";
import { StatusBadge } from "../../../../components/admin/StatusBadge";
import { useAdminLocale } from "../../../../components/admin/AdminLocaleProvider";

type SupportMessage = {
  id: string;
  userId: string | null;
  phone: string;
  name: string | null;
  message: string;
  reply: string | null;
  status: "OPEN" | "ANSWERED";
  contextKind: string | null;
  contextId: string | null;
  createdAt: string;
  repliedAt: string | null;
};

type ListResponse = { items: SupportMessage[] };

type ReplyResponse = SupportMessage & { whatsappDelivered?: boolean };

const STATUS_OPTIONS = ["", "OPEN", "ANSWERED"] as const;

export default function AdminMessagesPage() {
  const { t, locale } = useAdminLocale();
  const [rows, setRows] = useState<SupportMessage[]>([]);
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [selected, setSelected] = useState<SupportMessage | null>(null);
  const [replyDraft, setReplyDraft] = useState("");
  const [sending, setSending] = useState(false);

  function load() {
    setLoading(true);
    setError("");
    const params = new URLSearchParams({ scope: "admin" });
    if (status) params.set("status", status);
    apiGet<ListResponse>(`/api/support/messages?${params}`)
      .then((data) => setRows(data.items ?? []))
      .catch((e) => setError(e instanceof Error ? e.message : t("error")))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    load();
  }, [status]);

  function openMessage(message: SupportMessage) {
    setSelected(message);
    setReplyDraft(message.reply ?? "");
    setError("");
    setSuccess("");
  }

  async function sendReply() {
    if (!selected) return;
    if (!replyDraft.trim()) {
      setError(t("messagesReplyRequired"));
      return;
    }
    setSending(true);
    setError("");
    setSuccess("");
    try {
      const updated = await apiPost<ReplyResponse>(
        `/api/support/messages/${selected.id}/reply`,
        { reply: replyDraft.trim() }
      );
      setRows((prev) =>
        prev.map((row) => (row.id === updated.id ? { ...row, ...updated } : row))
      );
      setSelected((prev) => (prev ? { ...prev, ...updated } : prev));
      setSuccess(
        updated.whatsappDelivered
          ? t("messagesReplySentWhatsApp")
          : t("messagesReplyNotDelivered")
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : t("error"));
    } finally {
      setSending(false);
    }
  }

  function formatWhen(iso: string | null) {
    if (!iso) return "—";
    return new Date(iso).toLocaleString(locale === "sw" ? "sw-TZ" : "en-GB", {
      timeZone: "Africa/Dar_es_Salaam",
      dateStyle: "medium",
      timeStyle: "short",
    });
  }

  function statusLabel(value: string) {
    if (value === "OPEN") return t("messagesStatusOpen");
    if (value === "ANSWERED") return t("messagesStatusAnswered");
    return value;
  }

  function contextTarget(row: { contextKind: string | null; contextId: string | null }) {
    if (!row.contextKind) return null;
    if (row.contextKind === "CATERING_QUOTE") {
      return { label: t("messagesContextCateringQuote"), href: "/admin/catering" };
    }
    if (row.contextKind === "SOCIAL_ORDER") {
      return { label: t("messagesContextSocialOrder"), href: "/admin/restaurant/social-orders" };
    }
    return { label: row.contextKind, href: null as string | null };
  }

  return (
    <div className="admin-dash">
      <AdminPageHeader
        title={t("messages")}
        actions={
          <>
            <select
              className="admin-input"
              aria-label={t("status")}
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              data-testid="messages-status-filter"
            >
              {STATUS_OPTIONS.map((opt) => (
                <option key={opt || "all"} value={opt}>
                  {opt ? statusLabel(opt) : t("messagesFilterAll")}
                </option>
              ))}
            </select>
            <button type="button" className="admin-btn secondary sm" onClick={load}>
              {t("refresh")}
            </button>
          </>
        }
      />
      <p className="admin-lead">{t("messagesAdminDesc")}</p>
      {error ? <p className="admin-error">{error}</p> : null}
      {success ? <p className="admin-success">{success}</p> : null}
      {loading ? <AdminLoading label={t("loading")} /> : null}

      {!loading ? (
        <AdminPanel title={t("messages")} badge={`${rows.length}`}>
          {rows.length === 0 ? (
            <p className="admin-empty">{t("messagesEmpty")}</p>
          ) : (
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>{t("customer")}</th>
                    <th>{t("messagesThreadTitle")}</th>
                    <th>{t("date")}</th>
                    <th>{t("status")}</th>
                    <th>{t("actions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.id} className={row.status === "OPEN" ? "admin-message-row--open" : undefined}>
                      <td>
                        <strong>{row.name?.trim() || "—"}</strong>
                        <br />
                        <small>{row.phone}</small>
                        {row.contextKind ? (
                          <>
                            <br />
                            <small data-testid="message-context-label">
                              {t("messagesContext")}: {contextTarget(row)?.label ?? row.contextKind}
                              {contextTarget(row)?.href ? (
                                <>
                                  {" · "}
                                  <Link
                                    href={contextTarget(row)!.href!}
                                    className="admin-link"
                                    data-testid="message-context-link"
                                  >
                                    {t("messagesOpenContext")} →
                                  </Link>
                                </>
                              ) : null}
                            </small>
                          </>
                        ) : null}
                      </td>
                      <td>
                        <span className="admin-message-preview">{row.message}</span>
                      </td>
                      <td>{formatWhen(row.createdAt)}</td>
                      <td>
                        <StatusBadge status={row.status} />
                      </td>
                      <td>
                        <div className="admin-inline-actions">
                          <button
                            type="button"
                            className="admin-btn sm"
                            onClick={() => openMessage(row)}
                            data-testid={`message-open-${row.id}`}
                          >
                            {t("messagesOpenThread")}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </AdminPanel>
      ) : null}

      {selected ? (
        <div className="admin-modal-overlay" onClick={() => setSelected(null)}>
          <div
            className="admin-modal admin-modal--wide"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
          >
            <header className="admin-modal__head">
              <div>
                <h2>{t("messagesThreadTitle")}</h2>
                <p className="admin-modal__sub">
                  {selected.name?.trim() || selected.phone} · {selected.phone}
                </p>
              </div>
              <button
                type="button"
                className="admin-btn secondary sm"
                onClick={() => setSelected(null)}
              >
                {t("close")}
              </button>
            </header>

            <div className="admin-order-detail">
              <section className="admin-order-detail__section">
                <h3 className="admin-form-section__title">{t("messagesFrom")}</h3>
                <p className="admin-order-detail__text">
                  <strong>{selected.name?.trim() || "—"}</strong> · {selected.phone}
                </p>
                <p className="admin-order-detail__text">
                  {t("messagesSentAt")}: {formatWhen(selected.createdAt)} ·{" "}
                  <StatusBadge status={selected.status} />
                </p>
                {selected.contextKind ? (
                  <p className="admin-order-detail__text" data-testid="message-context-detail">
                    {t("messagesContext")}: {contextTarget(selected)?.label ?? selected.contextKind}
                    {selected.contextId ? ` · ${selected.contextId}` : ""}
                    {contextTarget(selected)?.href ? (
                      <>
                        {" · "}
                        <Link
                          href={contextTarget(selected)!.href!}
                          className="admin-link"
                          data-testid="message-context-link"
                        >
                          {t("messagesOpenContext")} →
                        </Link>
                      </>
                    ) : null}
                  </p>
                ) : null}
              </section>

              <section className="admin-order-detail__section">
                <h3 className="admin-form-section__title">{t("messagesThreadTitle")}</h3>
                <p className="admin-order-detail__text" data-testid="support-message-thread">
                  {selected.message}
                </p>
                {selected.repliedAt ? (
                  <p className="admin-order-detail__text">
                    <small>
                      {t("messagesStatusAnswered")} · {formatWhen(selected.repliedAt)}
                    </small>
                  </p>
                ) : null}
              </section>

              <section className="admin-order-detail__section">
                <h3 className="admin-form-section__title">{t("messagesReplyLabel")}</h3>
                <textarea
                  className="admin-input"
                  rows={4}
                  value={replyDraft}
                  onChange={(e) => setReplyDraft(e.target.value)}
                  placeholder={t("messagesReplyPlaceholder")}
                  data-testid="support-reply-input"
                  style={{ width: "100%", resize: "vertical" }}
                />
                {error ? <p className="admin-error">{error}</p> : null}
                {success ? <p className="admin-success">{success}</p> : null}
                <div className="admin-inline-actions" style={{ marginTop: "0.75rem" }}>
                  <button
                    type="button"
                    className="admin-btn"
                    disabled={sending}
                    onClick={sendReply}
                    data-testid="support-reply-submit"
                  >
                    {sending ? t("messagesReplySending") : t("messagesReplySend")}
                  </button>
                  <button
                    type="button"
                    className="admin-btn secondary"
                    onClick={() => setSelected(null)}
                  >
                    {t("close")}
                  </button>
                </div>
              </section>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
