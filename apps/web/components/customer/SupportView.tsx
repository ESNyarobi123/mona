"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { apiGet, apiPost, getStoredUser, type StoredUser } from "../../lib/admin-api";
import { WhatsAppDirectLink } from "../shared/WhatsAppDirectLink";
import { useAppLocale } from "../providers/AppLocaleProvider";

type SupportInfo = {
  lipaNamba: string | null;
  lipaNambaName: string;
  whatsappUrl: string | null;
  phoneDisplay: string | null;
  botConnected: boolean;
};

type SupportMessageRow = {
  id: string;
  name: string | null;
  message: string;
  reply: string | null;
  status: "OPEN" | "ANSWERED";
  contextKind: string | null;
  contextId: string | null;
  createdAt: string;
  repliedAt: string | null;
};

const FAQ_KEYS = [
  { q: "faq1q" as const, a: "faq1a" as const },
  { q: "faq2q" as const, a: "faq2a" as const },
  { q: "faq3q" as const, a: "faq3a" as const },
  { q: "faq4q" as const, a: "faq4a" as const },
  { q: "faq5q" as const, a: "faq5a" as const },
  { q: "faq6q" as const, a: "faq6a" as const },
];

export function SupportView() {
  const { t, locale } = useAppLocale();
  const [info, setInfo] = useState<SupportInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  const [me, setMe] = useState<StoredUser | null>(null);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [msgError, setMsgError] = useState("");
  const [msgSuccess, setMsgSuccess] = useState("");
  const [messages, setMessages] = useState<SupportMessageRow[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);

  useEffect(() => {
    apiGet<SupportInfo>("/api/support")
      .then(setInfo)
      .catch(() => setInfo(null))
      .finally(() => setLoading(false));
  }, []);

  const loadMessages = useCallback(async (phoneArg?: string, asUser?: boolean) => {
    setMessagesLoading(true);
    try {
      const path =
        asUser || !phoneArg
          ? "/api/support/messages"
          : `/api/support/messages?phone=${encodeURIComponent(phoneArg)}`;
      const list = await apiGet<SupportMessageRow[]>(path);
      setMessages(Array.isArray(list) ? list : []);
    } catch {
      // Guest lookup with an invalid/empty phone — keep the current list quiet.
    } finally {
      setMessagesLoading(false);
    }
  }, []);

  useEffect(() => {
    const stored = getStoredUser();
    setMe(stored);
    if (stored) {
      setName(stored.name ?? "");
      setPhone(stored.phone);
      void loadMessages(undefined, true);
    }
  }, [loadMessages]);

  useEffect(() => {
    if (me) return;
    const trimmed = phone.trim();
    if (trimmed.length < 9) {
      setMessages([]);
      return;
    }
    const id = window.setTimeout(() => {
      void loadMessages(trimmed);
    }, 450);
    return () => window.clearTimeout(id);
  }, [phone, me, loadMessages]);

  async function sendSupportMessage(e: FormEvent) {
    e.preventDefault();
    setMsgError("");
    setMsgSuccess("");
    if (name.trim().length < 2 || message.trim().length < 2) {
      setMsgError(t("supportMessageRequired"));
      return;
    }
    if (!me && phone.trim().length < 9) {
      setMsgError(t("supportMessagePhoneRequired"));
      return;
    }
    setSending(true);
    try {
      await apiPost("/api/support/messages", {
        name: name.trim(),
        phone: phone.trim(),
        message: message.trim(),
      });
      setMsgSuccess(t("supportMessageSent"));
      setMessage("");
      await loadMessages(me ? undefined : phone.trim(), !!me);
    } catch (err) {
      setMsgError(err instanceof Error ? err.message : t("loadFailed"));
    } finally {
      setSending(false);
    }
  }

  async function copyLipa() {
    if (!info?.lipaNamba) return;
    try {
      await navigator.clipboard.writeText(info.lipaNamba);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* ignore */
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
    <div className="support-page">
      <header className="support-page__hero">
        <div className="support-page__hero-icon" aria-hidden>
          🆘
        </div>
        <div>
          <p className="support-page__eyebrow">{t("supportEyebrow")}</p>
          <h1 className="support-page__title">{t("supportTitle")}</h1>
          <p className="support-page__sub">{t("supportSub")}</p>
        </div>
      </header>

      {loading ? (
        <div className="account-loading account-loading--inline">
          <div className="account-loading__spinner" aria-hidden />
          <p>{t("loading")}</p>
        </div>
      ) : (
        <div className="support-page__grid">
          <section className="support-card support-card--message">
            <div className="support-message-head">
              <span className="support-card__icon" aria-hidden>
                ✉️
              </span>
              <div>
                <h2>{t("supportMessageTitle")}</h2>
                <p>{t("supportMessageSub")}</p>
              </div>
            </div>
            <form className="support-message-form" onSubmit={sendSupportMessage}>
              <label className="checkout-field">
                <span className="checkout-field__label">
                  {t("supportMessageName")} <em className="checkout-field__req">*</em>
                </span>
                <div className="checkout-field__wrap">
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={t("supportMessageNamePlaceholder")}
                    required
                    minLength={2}
                    autoComplete="name"
                    data-testid="support-message-name"
                  />
                </div>
              </label>

              <label className="checkout-field">
                <span className="checkout-field__label">
                  {t("supportMessagePhone")} <em className="checkout-field__req">*</em>
                </span>
                <div className="checkout-field__wrap">
                  <input
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder={t("supportMessagePhonePlaceholder")}
                    required
                    readOnly={!!me}
                    inputMode="tel"
                    autoComplete="tel"
                    data-testid="support-message-phone"
                  />
                </div>
                <small className="support-message-hint">{t("supportMessagePhoneNote")}</small>
              </label>

              <label className="checkout-field">
                <span className="checkout-field__label">
                  {t("supportMessageLabel")} <em className="checkout-field__req">*</em>
                </span>
                <div className="checkout-field__wrap checkout-field__wrap--textarea">
                  <textarea
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    rows={4}
                    placeholder={t("supportMessagePlaceholder")}
                    required
                    minLength={2}
                    data-testid="support-message-text"
                  />
                </div>
              </label>

              {msgError ? <p className="auth-form__error">{msgError}</p> : null}
              {msgSuccess ? <p className="auth-toast auth-toast--success">{msgSuccess}</p> : null}

              <button
                type="submit"
                className="landing-btn landing-btn--orange support-message-form__submit"
                disabled={sending}
                data-testid="support-message-submit"
              >
                {sending ? t("supportMessageSending") : t("supportMessageSend")}
              </button>
            </form>
          </section>

          <section className="support-card support-card--my-messages">
            <div className="support-message-head">
              <span className="support-card__icon" aria-hidden>
                💬
              </span>
              <div>
                <h2>{t("supportMessageMyTitle")}</h2>
                <p>{t("supportMessageMySub")}</p>
              </div>
              {!me && phone.trim().length >= 9 ? (
                <button
                  type="button"
                  className="landing-btn landing-btn--ghost support-message-check"
                  onClick={() => loadMessages(phone.trim())}
                  disabled={messagesLoading}
                >
                  {t("supportMessageCheck")}
                </button>
              ) : null}
            </div>

            {messagesLoading ? (
              <p className="support-card__muted">{t("supportMessageLoading")}</p>
            ) : messages.length === 0 ? (
              <p className="support-card__muted">{t("supportMessageEmpty")}</p>
            ) : (
              <ul className="support-message-list" data-testid="support-messages-list">
                {messages.map((m) => (
                  <li
                    key={m.id}
                    className="support-message-item"
                    data-testid="support-message-item"
                    data-status={m.status}
                  >
                    <div className="support-message-item__head">
                      <span
                        className={`support-message-item__badge support-message-item__badge--${m.status.toLowerCase()}`}
                      >
                        {m.status === "ANSWERED"
                          ? t("supportMessageStatusAnswered")
                          : t("supportMessageStatusOpen")}
                      </span>
                      <small>{formatWhen(m.createdAt)}</small>
                    </div>
                    <p className="support-message-item__body">{m.message}</p>
                    {m.reply ? (
                      <div className="support-message-item__reply">
                        <strong>{t("supportMessageReplyLabel")}</strong>
                        <p>{m.reply}</p>
                        {m.repliedAt ? <small>{formatWhen(m.repliedAt)}</small> : null}
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <WhatsAppDirectLink className="support-card support-card--whatsapp">
            <span className="support-card__icon" aria-hidden>
              💬
            </span>
            <div>
              <h2>{t("navWhatsapp")}</h2>
              <p>
                {info?.phoneDisplay
                  ? `${t("chatWith")} ${info.phoneDisplay}`
                  : t("openWhatsappBot")}
              </p>
            </div>
          </WhatsAppDirectLink>

          <section className="support-card support-card--lipa">
            <span className="support-card__icon" aria-hidden>
              💳
            </span>
            <div>
              <h2>{t("supportPayTitle")}</h2>
              <p>1. {t("supportPayPush")}</p>
              <p>2. {t("supportPayManual").replace("{name}", info?.lipaNambaName || "LOCKWOOD")}</p>
              {info?.lipaNamba ? (
                <p className="support-lipa__number">
                  <small>
                    {t("supportPayFallback")}: {info.lipaNamba} · {info.lipaNambaName}
                  </small>
                </p>
              ) : null}
            </div>
            {info?.lipaNamba ? (
              <button type="button" className="landing-btn landing-btn--ghost" onClick={copyLipa}>
                {copied ? t("copied") : t("copy")}
              </button>
            ) : null}
          </section>

          <section className="support-card support-card--catering">
            <span className="support-card__icon" aria-hidden>
              🍽️
            </span>
            <div>
              <h2>{t("supportCateringTitle")}</h2>
              <p>{t("supportCateringBody")}</p>
              <div className="support-links support-links--inline">
                <Link href="/catering">{t("supportCateringCta")}</Link>
                <Link href="/catering/requests">{t("supportCateringMy")}</Link>
              </div>
            </div>
          </section>

          <section className="support-faq">
            <h2>FAQ</h2>
            <ul>
              {FAQ_KEYS.map((item, i) => (
                <li key={item.q} className="support-faq__item">
                  <button
                    type="button"
                    className="support-faq__q"
                    aria-expanded={openFaq === i}
                    onClick={() => setOpenFaq(openFaq === i ? null : i)}
                  >
                    {t(item.q)}
                  </button>
                  {openFaq === i ? <p className="support-faq__a">{t(item.a)}</p> : null}
                </li>
              ))}
            </ul>
          </section>

          <section className="support-card support-card--links">
            <h2>{t("links")}</h2>
            <div className="support-links">
              <Link href="/account">{t("navOverview")}</Link>
              <Link href="/restaurant/orders">{t("navRestOrders")}</Link>
              <Link href="/grocery/orders">{t("navGrocOrders")}</Link>
              <Link href="/catering">{t("navCatering")}</Link>
              <Link href="/catering/requests">{t("navCateringOrders")}</Link>
              <Link href="/restaurant/slots">{t("slotsPageTitle")}</Link>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
