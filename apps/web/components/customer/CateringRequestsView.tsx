"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { apiDelete, apiGet, apiPost, getStoredUser } from "../../lib/admin-api";
import { formatDate, formatMoney } from "../../lib/format";
import { ServiceCategoryToggle } from "../landing/ServiceCategoryToggle";
import { useAppLocale } from "../providers/AppLocaleProvider";

type CateringRequest = {
  id: string;
  kind: "PACKAGE" | "CUSTOM_QUOTE";
  eventType: string;
  eventAt: string;
  location: string;
  guestCount: number;
  status: string;
  quotedPrice: string | number | null;
  adminNote: string | null;
  cancellationReason: string | null;
  orderId: string | null;
  paymentStatus?: string | null;
  package?: { nameEn: string; nameSw: string } | null;
};

type SupportMessageRow = {
  id: string;
  message: string;
  reply: string | null;
  status: string;
  contextKind: string | null;
  contextId: string | null;
  createdAt: string;
  repliedAt: string | null;
};

type ListResponse = { items: CateringRequest[] };

const EVENT_LABEL: Record<string, "cateringEventWedding" | "cateringEventSendOff" | "cateringEventCorporate" | "cateringEventBirthday" | "cateringEventFuneral" | "cateringEventOther"> = {
  WEDDING: "cateringEventWedding",
  SEND_OFF: "cateringEventSendOff",
  CORPORATE: "cateringEventCorporate",
  BIRTHDAY: "cateringEventBirthday",
  FUNERAL: "cateringEventFuneral",
  OTHER: "cateringEventOther",
};

function statusClass(status: string) {
  if (status === "CONFIRMED" || status === "PREPARING" || status === "COMPLETED") return "confirmed";
  if (status === "CANCELLED" || status === "REJECTED") return "cancelled";
  return "pending";
}

export function CateringRequestsView() {
  const router = useRouter();
  const { locale, t } = useAppLocale();
  const user = getStoredUser();
  const [rows, setRows] = useState<CateringRequest[]>([]);
  const [supportMessages, setSupportMessages] = useState<SupportMessageRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [askTarget, setAskTarget] = useState<string | null>(null);
  const [askDraft, setAskDraft] = useState("");
  const [askError, setAskError] = useState("");
  const [cancelTarget, setCancelTarget] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelError, setCancelError] = useState("");

  function load() {
    if (!user) {
      setLoading(false);
      return;
    }
    setLoading(true);
    Promise.all([
      apiGet<ListResponse>(`/api/catering/requests?userId=${user.id}`),
      apiGet<SupportMessageRow[]>("/api/support/messages").catch(() => []),
    ])
      .then(([data, messages]) => {
        setRows(data.items);
        setSupportMessages(Array.isArray(messages) ? messages : []);
      })
      .catch((e) => setError(e instanceof Error ? e.message : t("orderFailed")))
      .finally(() => setLoading(false));
  }

  async function refreshMessages() {
    try {
      const messages = await apiGet<SupportMessageRow[]>("/api/support/messages");
      setSupportMessages(Array.isArray(messages) ? messages : []);
    } catch {
      /* keep existing thread quietly */
    }
  }

  useEffect(() => {
    if (!user) {
      router.replace(`/login?next=${encodeURIComponent("/catering/requests")}`);
      return;
    }
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  function openAsk(id: string) {
    setAskTarget(id);
    setAskDraft("");
    setAskError("");
    setCancelTarget(null);
    setCancelReason("");
    setCancelError("");
  }

  function closeAsk() {
    setAskTarget(null);
    setAskDraft("");
    setAskError("");
  }

  function openCancel(id: string) {
    setCancelTarget(id);
    setCancelReason("");
    setCancelError("");
    setAskTarget(null);
    setAskDraft("");
    setAskError("");
  }

  function closeCancel() {
    setCancelTarget(null);
    setCancelReason("");
    setCancelError("");
  }

  async function submitAsk(e: React.FormEvent, id: string) {
    e.preventDefault();
    const message = askDraft.trim();
    if (message.length < 2) {
      setAskError(t("cateringAskError"));
      return;
    }
    setBusyId(id);
    setAskError("");
    setSuccess("");
    try {
      await apiPost("/api/support/messages", {
        ...(user?.name ? { name: user.name } : {}),
        ...(user?.phone ? { phone: user.phone } : {}),
        message,
        contextKind: "CATERING_QUOTE",
        contextId: id,
      });
      closeAsk();
      setSuccess(t("cateringQuestionSent"));
      await refreshMessages();
    } catch (err) {
      setAskError(err instanceof Error ? err.message : t("orderFailed"));
    } finally {
      setBusyId(null);
    }
  }

  async function submitCancel(e: React.FormEvent, id: string) {
    e.preventDefault();
    const reason = cancelReason.trim();
    if (!reason) {
      setCancelError(t("cateringCancelReasonRequired"));
      return;
    }
    setBusyId(id);
    setCancelError("");
    setSuccess("");
    try {
      await apiDelete(`/api/catering/requests/${id}`, { reason });
      closeCancel();
      load();
    } catch (err) {
      setCancelError(err instanceof Error ? err.message : t("orderFailed"));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="store-page catering-page">
      <ServiceCategoryToggle />

      <header className="store-page__head">
        <div>
          <p className="store-page__eyebrow">Monana Food</p>
          <h1 className="store-page__title">{t("cateringMyRequests")}</h1>
          <p className="store-page__sub">{t("cateringMyRequestsSub")}</p>
        </div>
        <Link href="/catering" className="landing-btn landing-btn--orange">
          {t("planCatering")}
        </Link>
      </header>

      {error ? <p className="form-error">{error}</p> : null}
      {success ? <p className="form-success">{success}</p> : null}

      {loading ? (
        <div className="account-loading account-loading--inline">
          <div className="account-loading__spinner" aria-hidden />
          <p>{t("loading")}</p>
        </div>
      ) : rows.length === 0 ? (
        <div className="catering-empty">
          <p>{t("cateringMyRequestsEmpty")}</p>
          <Link href="/catering" className="landing-btn landing-btn--navy">
            {t("planCatering")}
          </Link>
        </div>
      ) : (
        <ul className="catering-request-list">
          {rows.map((row) => {
            const title = row.package
              ? locale === "sw"
                ? row.package.nameSw
                : row.package.nameEn
              : t("cateringKindQuote");
            const eventKey = EVENT_LABEL[row.eventType] ?? "cateringEventOther";
            const paymentLocked =
              row.paymentStatus === "PAID" || row.paymentStatus === "AWAITING_CONFIRMATION";
            const isQuoted = row.status === "QUOTED";
            const canPay = isQuoted && !!row.orderId && !paymentLocked;
            const canCancel =
              (row.status === "PENDING" || row.status === "QUOTED") && !paymentLocked;
            const rowMessages = supportMessages
              .filter(
                (m) => m.contextKind === "CATERING_QUOTE" && m.contextId === row.id
              )
              .slice()
              .sort(
                (a, b) =>
                  new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
              );
            const statusLabel =
              row.paymentStatus === "AWAITING_CONFIRMATION"
                ? t("cateringStatusAwaitingPayConfirm")
                : row.paymentStatus === "PAID" || row.status === "CONFIRMED"
                  ? t("cateringStatusConfirmed")
                  : row.status === "QUOTED"
                    ? t("cateringStatusQuoted")
                    : row.status === "PENDING"
                      ? t("cateringStatusPending")
                      : row.status === "REJECTED"
                        ? t("cateringStatusRejected")
                        : row.status === "CANCELLED"
                          ? t("cateringStatusCancelled")
                          : row.status.replace(/_/g, " ");
            return (
              <li key={row.id} className="catering-request-card" data-request-id={row.id}>
                <div className="catering-request-card__top">
                  <span className="catering-request-card__kind">
                    {row.kind === "PACKAGE" ? t("cateringKindPackage") : t("cateringKindQuote")}
                  </span>
                  <span className={`order-status order-status--${statusClass(row.status)}`}>
                    {statusLabel}
                  </span>
                </div>
                <strong>{title}</strong>
                <p>
                  {t(eventKey)} · {row.guestCount} {t("cateringGuests").toLowerCase()}
                </p>
                <p className="catering-request-card__meta">
                  {formatDate(row.eventAt)} · {row.location}
                </p>
                {row.quotedPrice != null ? (
                  <p className="catering-request-card__price">{formatMoney(Number(row.quotedPrice))}</p>
                ) : null}

                {row.status === "REJECTED" && row.adminNote ? (
                  <p
                    className="catering-request-card__meta catering-request-card__reason"
                    data-testid="catering-reject-reason"
                  >
                    <strong>{t("cateringRejectReason")}:</strong> {row.adminNote}
                  </p>
                ) : null}
                {row.status === "CANCELLED" && row.cancellationReason ? (
                  <p
                    className="catering-request-card__meta catering-request-card__reason"
                    data-testid="catering-cancel-reason"
                  >
                    <strong>{t("cateringCancelReason")}:</strong> {row.cancellationReason}
                  </p>
                ) : null}

                {rowMessages.length > 0 ? (
                  <div
                    className="catering-request-card__messages"
                    data-testid="catering-support-thread"
                  >
                    {rowMessages.map((msg) => (
                      <div
                        key={msg.id}
                        className="catering-support-message"
                        data-testid="catering-support-message"
                      >
                        <p>
                          <strong>{t("cateringYourQuestion")}:</strong> {msg.message}
                        </p>
                        {msg.reply ? (
                          <p data-testid="catering-support-reply">
                            <strong>{t("cateringTeamReply")}:</strong> {msg.reply}
                          </p>
                        ) : (
                          <p className="catering-request-card__meta">
                            {t("cateringQuestionAwaitingReply")}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                ) : null}

                <div className="catering-request-card__actions">
                  {isQuoted && canPay ? (
                    <Link
                      href={`/pay/${row.orderId}`}
                      className="landing-btn landing-btn--orange"
                      data-testid="catering-pay"
                    >
                      {t("cateringPayNow")}
                    </Link>
                  ) : null}
                  {isQuoted ? (
                    <button
                      type="button"
                      className="landing-btn landing-btn--navy"
                      disabled={busyId === row.id}
                      onClick={() => openAsk(row.id)}
                      data-testid="catering-ask-before-pay"
                    >
                      {t("cateringAskBeforePay")}
                    </button>
                  ) : null}
                  {canCancel ? (
                    <button
                      type="button"
                      className="landing-btn landing-btn--ghost"
                      disabled={busyId === row.id}
                      onClick={() => openCancel(row.id)}
                      data-testid="catering-cancel-request"
                    >
                      {t("cateringCancelRequest")}
                    </button>
                  ) : null}
                </div>

                {askTarget === row.id ? (
                  <form
                    className="catering-question-form"
                    onSubmit={(e) => submitAsk(e, row.id)}
                    data-testid="catering-ask-form"
                  >
                    <label className="checkout-field">
                      <span>{t("cateringAskQuestionLabel")}</span>
                      <textarea
                        rows={3}
                        required
                        minLength={2}
                        value={askDraft}
                        onChange={(e) => {
                          setAskDraft(e.target.value);
                          if (askError) setAskError("");
                        }}
                        placeholder={t("cateringAskQuestionPlaceholder")}
                        data-testid="catering-ask-input"
                      />
                    </label>
                    {askError ? (
                      <p className="form-error" data-testid="catering-ask-error">
                        {askError}
                      </p>
                    ) : null}
                    <div className="catering-request-card__actions">
                      <button
                        type="submit"
                        className="landing-btn landing-btn--orange"
                        disabled={busyId === row.id}
                        data-testid="catering-ask-submit"
                      >
                        {busyId === row.id ? t("cateringAskSending") : t("cateringAskSubmit")}
                      </button>
                      <button
                        type="button"
                        className="landing-btn landing-btn--ghost"
                        onClick={closeAsk}
                        data-testid="catering-ask-close"
                      >
                        {t("cateringCancelClose")}
                      </button>
                    </div>
                  </form>
                ) : null}

                {cancelTarget === row.id ? (
                  <form
                    className="catering-cancel-form"
                    onSubmit={(e) => submitCancel(e, row.id)}
                    data-testid="catering-cancel-form"
                  >
                    <label className="checkout-field">
                      <span>{t("cateringCancelReasonInput")}</span>
                      <textarea
                        rows={3}
                        required
                        value={cancelReason}
                        onChange={(e) => {
                          setCancelReason(e.target.value);
                          if (cancelError) setCancelError("");
                        }}
                        placeholder={t("cateringCancelReasonPlaceholder")}
                        data-testid="catering-cancel-reason-input"
                      />
                    </label>
                    {cancelError ? (
                      <p className="form-error" data-testid="catering-cancel-reason-error">
                        {cancelError}
                      </p>
                    ) : null}
                    <div className="catering-request-card__actions">
                      <button
                        type="submit"
                        className="landing-btn landing-btn--orange"
                        disabled={busyId === row.id}
                        data-testid="catering-cancel-reason-submit"
                      >
                        {t("cateringCancelSubmit")}
                      </button>
                      <button
                        type="button"
                        className="landing-btn landing-btn--ghost"
                        onClick={closeCancel}
                        data-testid="catering-cancel-reason-close"
                      >
                        {t("cateringCancelClose")}
                      </button>
                    </div>
                  </form>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
