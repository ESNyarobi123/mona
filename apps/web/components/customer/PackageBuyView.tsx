"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { apiGet, apiPost, getStoredUser } from "../../lib/admin-api";
import { formatMoney, UNIT_LABELS } from "../../lib/format";
import { appOrigin } from "../../lib/share";
import { useAppLocale } from "../providers/AppLocaleProvider";
import { GroceryDeliverySlotPicker } from "./GroceryDeliverySlotPicker";
import { CheckoutGiftFields } from "./CheckoutGiftFields";
import { WhatsAppShareLink } from "./WhatsAppShareLink";

type OneOffItem = {
  productId: string;
  name: string;
  unit: string;
  inStock: boolean;
  quantity: number;
  originalPrice: number;
  price: number;
  originalLineTotal: number;
  lineTotal: number;
};

type OneOffDetails = {
  package: {
    id: string;
    name: string;
    description: string | null;
    promoLabel: string | null;
    kind: string;
    price: number;
    discountPercent: number;
    freeDelivery: boolean;
    orderCutoffHours: number;
  };
  items: OneOffItem[];
  pricing: {
    subtotal: number;
    discountPercent: number;
    discountAmount: number;
    total: number;
    itemCount: number;
  };
  deliverySlots: { date: string; label: string; deliveryAt: string; weekLabel: string }[];
};

type Quote = {
  subtotal: number;
  deliveryFee: number;
  total: number;
  freeDelivery: boolean;
  amountToFreeDelivery: number | null;
};

export function PackageBuyView({ packageId }: { packageId: string }) {
  const router = useRouter();
  const { locale, t } = useAppLocale();
  const [details, setDetails] = useState<OneOffDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [address, setAddress] = useState("");
  const [note, setNote] = useState("");
  const [giftToName, setGiftToName] = useState("");
  const [giftToPhone, setGiftToPhone] = useState("");
  const [selectedSlot, setSelectedSlot] = useState("");
  const [paymentTiming, setPaymentTiming] = useState<"PAY_NOW" | "PAY_ON_DELIVERY">("PAY_NOW");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError("");
    apiGet<OneOffDetails>(`/api/grocery/packages/${packageId}/one-off?locale=${locale}`)
      .then((data) => {
        if (cancelled) return;
        setDetails(data);
        setSelectedSlot(data.deliverySlots[0]?.deliveryAt ?? "");
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : t("actionFailed"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [packageId, locale]);

  useEffect(() => {
    if (!details) return;
    const trimmed = address.trim();
    if (trimmed.length < 3) {
      setQuote(null);
      return;
    }
    const timer = window.setTimeout(() => {
      apiPost<Quote>("/api/delivery/quote", {
        module: "GROCERY",
        address: trimmed,
        packageId,
      })
        .then(setQuote)
        .catch(() => setQuote(null));
    }, 400);
    return () => window.clearTimeout(timer);
  }, [details, packageId, address]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!details) return;
    const user = getStoredUser();
    if (!user) {
      router.push(`/login?next=${encodeURIComponent(`/grocery/packages/${packageId}/buy`)}`);
      return;
    }
    if (!address.trim()) {
      setError(t("addressRequired"));
      return;
    }
    if (!note.trim() || note.trim().length < 3) {
      setError(t("extraDetailsRequired"));
      return;
    }
    if (!selectedSlot) {
      setError(t("pickDeliverySlot"));
      return;
    }
    if (details.items.some((it) => it.inStock === false)) {
      setError(t("cartHasOutOfStock"));
      return;
    }

    setSubmitting(true);
    setError("");
    try {
      const body: Record<string, unknown> = {
        userId: user.id,
        module: "GROCERY",
        channel: "WEB",
        packageId,
        address: address.trim(),
        note: note.trim(),
        scheduledFor: selectedSlot,
        paymentTiming,
      };
      if (giftToName.trim()) body.giftToName = giftToName.trim();
      if (giftToPhone.trim()) body.giftToPhone = giftToPhone.trim();

      const order = await apiPost<{ id: string; kind?: string }>("/api/orders", body);

      if (order.kind === "ORDER") {
        setSuccess(t("checkoutPayLaterRequestSent"));
        setTimeout(() => router.push("/grocery/orders"), 800);
      } else {
        setSuccess(t("checkoutCreated"));
        setTimeout(() => router.push(`/pay/${order.id}`), 800);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("orderFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  const pct = details?.pricing.discountPercent ?? 0;
  const itemsTotal = details?.pricing.total ?? 0;
  const grandTotal = quote?.total ?? itemsTotal;
  const unitLabel = (unit: string) => UNIT_LABELS[unit] ?? unit;

  if (loading) {
    return (
      <div className="account-loading account-loading--inline">
        <div className="account-loading__spinner" aria-hidden />
        <p>{t("loading")}</p>
      </div>
    );
  }

  if (loadError || !details) {
    return (
      <div className="checkout-page checkout-page--green" data-testid="package-buy-page">
        <div className="checkout-empty">
          <div className="checkout-empty__icon" aria-hidden>
            📦
          </div>
          <h2>{t("noPackages")}</h2>
          <p>{loadError}</p>
          <div className="checkout-empty__actions">
            <Link href="/grocery/packages" className="landing-btn landing-btn--orange">
              {t("buyPackageBack")}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const shareText = `${t("sharePackageLead")} ${details.package.name}${
    pct > 0 ? ` (-${pct}%) · ${formatMoney(itemsTotal)}` : ` · ${formatMoney(itemsTotal)}`
  }\n${appOrigin()}/grocery/packages/${packageId}`;

  return (
    <div className="checkout-page checkout-page--green" data-testid="package-buy-page">
      <header className="checkout-page__hero">
        <div className="checkout-page__hero-icon checkout-page__hero-icon--green" aria-hidden>
          <span>📦</span>
        </div>
        <div className="checkout-page__hero-text">
          <p className="checkout-page__eyebrow">Monana Market</p>
          <h1 className="checkout-page__title">{details.package.name}</h1>
          <p className="checkout-page__sub">{t("buyPackageSub")}</p>
        </div>
      </header>

      <Link href="/grocery/packages" className="checkout-page__back">
        ← {t("buyPackageBack")}
      </Link>

      <form className="checkout-page__form" onSubmit={submit}>
        <section className="checkout-card">
          <header className="checkout-card__head">
            <span className="checkout-card__step">1</span>
            <div>
              <h2>{t("orderSummary")}</h2>
              <p>
                {details.items.length} {t("types")} · {t("packageOneOffBadge")}
              </p>
            </div>
          </header>
          {details.package.promoLabel ? (
            <div className="checkout-package-promo">🏷️ {details.package.promoLabel}</div>
          ) : null}
          <ul className="checkout-lines">
            {details.items.map((item) => (
              <li key={item.productId} className="checkout-line">
                <div className="checkout-line__thumb checkout-line__thumb--green" aria-hidden>
                  🛒
                </div>
                <div className="checkout-line__body">
                  <strong className="checkout-line__name">{item.name}</strong>
                  <span className="checkout-line__meta">
                    {item.price !== item.originalPrice ? (
                      <>
                        <s>{formatMoney(item.originalPrice)}</s>{" "}
                      </>
                    ) : null}
                    {formatMoney(item.price)} / {unitLabel(item.unit)}
                  </span>
                  <span className="checkout-line__qty">
                    {t("qtyLabel")}: ×{item.quantity}
                  </span>
                </div>
                <strong className="checkout-line__total">{formatMoney(item.lineTotal)}</strong>
              </li>
            ))}
          </ul>
          <div className="checkout-card__subtotal">
            <span>{t("subtotal")}</span>
            <strong>{formatMoney(itemsTotal)}</strong>
          </div>
          {pct > 0 ? (
            <div className="checkout-card__subtotal" data-testid="package-buy-savings">
              <span>
                {t("packageYouSave")} ({pct}%)
              </span>
              <strong>-{formatMoney(details.pricing.discountAmount)}</strong>
            </div>
          ) : null}
          {quote ? (
            <div className="checkout-card__subtotal checkout-card__delivery">
              <span>{t("deliveryFee")}</span>
              <strong>
                {quote.freeDelivery ? t("deliveryFree") : formatMoney(quote.deliveryFee)}
              </strong>
            </div>
          ) : address.trim().length >= 3 ? (
            <p className="checkout-card__quote-hint">{t("checkoutAddressHint")}</p>
          ) : null}
          {quote?.amountToFreeDelivery ? (
            <p className="checkout-card__free-hint">
              {t("deliveryFreeHint").replace("{amount}", formatMoney(quote.amountToFreeDelivery))}
            </p>
          ) : null}
          <div className="checkout-card__total" data-testid="package-buy-total">
            <span>{t("orderTotal")}</span>
            <strong>{formatMoney(grandTotal)}</strong>
          </div>
          <div className="checkout-card__share">
            <WhatsAppShareLink
              message={shareText}
              className="checkout-share-btn"
              testId="package-buy-share"
            >
              🔗 {t("shareButton")}
            </WhatsAppShareLink>
          </div>
        </section>

        <section className="checkout-card">
          <header className="checkout-card__head">
            <span className="checkout-card__step">2</span>
            <div>
              <h2>{t("checkoutDeliveryDay")}</h2>
              <p>{t("checkoutDeliveryHint")}</p>
            </div>
          </header>
          <GroceryDeliverySlotPicker
            className="checkout-delivery-picker"
            slots={details.deliverySlots}
            value={selectedSlot}
            onChange={setSelectedSlot}
            emptyLabel={t("noDeliverySlots")}
          />
          <div className="checkout-fields">
            <label className="checkout-field">
              <span className="checkout-field__label">
                {t("fullAddress")} <em className="checkout-field__req">*</em>
              </span>
              <div className="checkout-field__wrap">
                <span className="checkout-field__icon" aria-hidden>
                  📍
                </span>
                <input
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder={t("checkoutAddressPlaceholder")}
                  required
                  autoComplete="street-address"
                  data-testid="package-buy-address"
                />
              </div>
            </label>

            <label className="checkout-field">
              <span className="checkout-field__label">
                {t("extraDetails")} <em className="checkout-field__req">*</em>
              </span>
              <div className="checkout-field__wrap checkout-field__wrap--textarea">
                <span className="checkout-field__icon checkout-field__icon--top" aria-hidden>
                  💬
                </span>
                <textarea
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  rows={3}
                  placeholder={t("notePlaceholder")}
                  required
                  minLength={3}
                  data-testid="package-buy-note"
                />
              </div>
            </label>
          </div>
        </section>

        <section className="checkout-card">
          <header className="checkout-card__head">
            <span className="checkout-card__step">3</span>
            <div>
              <h2>{t("paymentTimingTitle")}</h2>
            </div>
          </header>
          <div className="checkout-payment-timing">
            <label
              className={`checkout-payment-timing__option ${
                paymentTiming === "PAY_NOW" ? "checkout-payment-timing__option--active" : ""
              }`}
            >
              <input
                type="radio"
                name="paymentTiming"
                value="PAY_NOW"
                checked={paymentTiming === "PAY_NOW"}
                onChange={() => setPaymentTiming("PAY_NOW")}
              />
              <span className="checkout-payment-timing__copy">
                <span className="checkout-payment-timing__label">
                  {t("paymentTimingNow")}
                  <span className="checkout-payment-timing__badge">
                    {t("paymentTimingNowRecommended")}
                  </span>
                </span>
              </span>
            </label>
            <label
              className={`checkout-payment-timing__option ${
                paymentTiming === "PAY_ON_DELIVERY" ? "checkout-payment-timing__option--active" : ""
              }`}
            >
              <input
                type="radio"
                name="paymentTiming"
                value="PAY_ON_DELIVERY"
                checked={paymentTiming === "PAY_ON_DELIVERY"}
                onChange={() => setPaymentTiming("PAY_ON_DELIVERY")}
              />
              <span>{t("paymentTimingLater")}</span>
            </label>
          </div>
          {paymentTiming === "PAY_ON_DELIVERY" ? (
            <p className="checkout-page__footer-hint">{t("payOnDeliveryNote")}</p>
          ) : null}
        </section>

        <CheckoutGiftFields
          step={4}
          name={giftToName}
          phone={giftToPhone}
          onNameChange={setGiftToName}
          onPhoneChange={setGiftToPhone}
        />

        <section className="checkout-trust">
          <span aria-hidden>🔒</span>
          <p>{t("checkoutTrust")}</p>
        </section>

        {error ? <p className="auth-form__error checkout-page__alert">{error}</p> : null}
        {success ? (
          <p className="auth-toast auth-toast--success checkout-page__alert">{success}</p>
        ) : null}

        <footer className="checkout-page__footer">
          <div className="checkout-page__footer-row">
            <span>{t("youPay")}</span>
            <strong>{formatMoney(grandTotal)}</strong>
          </div>
          <p className="checkout-page__footer-hint">
            {paymentTiming === "PAY_ON_DELIVERY"
              ? t("payOnDeliveryNote")
              : t("paymentAfterConfirm")}
          </p>
          <button
            type="submit"
            className="landing-btn checkout-page__submit landing-btn--orange"
            disabled={submitting || !!success}
            data-testid="package-buy-submit"
          >
            {submitting
              ? t("submittingOrder")
              : success
                ? t("orderSubmitted")
                : paymentTiming === "PAY_ON_DELIVERY"
                  ? t("sendPayLaterRequest")
                  : t("confirmOrderStep")}
          </button>
          <Link href="/grocery/packages" className="checkout-page__continue">
            {t("buyPackageBack")}
          </Link>
        </footer>
      </form>
    </div>
  );
}
