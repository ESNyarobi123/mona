"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { apiGet, apiPost, getStoredUser } from "../../lib/admin-api";
import { formatMoney, UNIT_LABELS } from "../../lib/format";
import { parsePackageItems } from "@monana/utils";
import { useAppLocale } from "../providers/AppLocaleProvider";

type StoreProduct = {
  id: string;
  name: string;
  price: string | number;
  unit: string;
  inStock: boolean;
  available: boolean;
};

type StoreSubscription = {
  id: string;
  status: string;
  package?: {
    id: string;
    name: string;
    items: unknown;
    discountPercent: number | string;
  } | null;
};

type Quote = {
  subtotal: number;
  deliveryFee: number;
  total: number;
  freeDelivery: boolean;
};

/**
 * Emergency grocery order (oda ya dharura):
 * customer needs goods TODAY (e.g. guests arrived outside their delivery days).
 * - Prefills quantities from an active subscription's package when there is one.
 * - Charges the admin-editable flat emergency fee on top of items + delivery.
 * - Order is flagged isEmergency; admin gets an instant 🚨 WhatsApp alert.
 */
export function EmergencyOrderView() {
  const router = useRouter();
  const { locale, t } = useAppLocale();
  const [products, setProducts] = useState<StoreProduct[]>([]);
  const [query, setQuery] = useState("");
  const [qtys, setQtys] = useState<Record<string, number>>({});
  const [fee, setFee] = useState<number | null>(null);
  const [prefillSource, setPrefillSource] = useState<string>("");
  const [address, setAddress] = useState("");
  const [note, setNote] = useState("");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [prods, feeData] = await Promise.all([
          apiGet<StoreProduct[]>("/api/grocery/products"),
          apiGet<{ fee: number }>("/api/grocery/emergency-fee"),
        ]);
        if (cancelled) return;
        setProducts(prods ?? []);
        setFee(Number(feeData?.fee ?? 0));

        const user = getStoredUser();
        if (user) {
          try {
            const subs = await apiGet<StoreSubscription[]>(
              `/api/grocery/subscriptions?userId=${encodeURIComponent(user.id)}`
            );
            const active = (subs ?? []).find((s) => s.status === "ACTIVE" && s.package);
            if (active?.package) {
              const basket = parsePackageItems(active.package.items) as Array<{
                productId?: string;
                quantity?: number;
              }>;
              if (basket.length) {
                const preset: Record<string, number> = {};
                for (const it of basket) {
                  if (it.productId && (it.quantity ?? 0) > 0) preset[it.productId] = it.quantity!;
                }
                setQtys(preset);
                setPrefillSource(active.package.name);
              }
            }
          } catch {
            // Prefill is optional — ignore subscription lookup failures.
          }
        }
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : t("actionFailed"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const trimmed = address.trim();
    if (trimmed.length < 3) {
      setQuote(null);
      return;
    }
    const items = Object.entries(qtys)
      .filter(([, qty]) => qty > 0)
      .map(([productId, quantity]) => ({ productId, quantity }));
    if (!items.length) {
      setQuote(null);
      return;
    }
    const timer = window.setTimeout(() => {
      apiPost<Quote>("/api/delivery/quote", { module: "GROCERY", address: trimmed, items })
        .then(setQuote)
        .catch(() => setQuote(null));
    }, 400);
    return () => window.clearTimeout(timer);
  }, [address, qtys]);

  const lines = useMemo(
    () =>
      Object.entries(qtys)
        .map(([id, qty]) => {
          const p = products.find((x) => x.id === id);
          return p ? { product: p, qty, total: Number(p.price) * qty } : null;
        })
        .filter((x): x is { product: StoreProduct; qty: number; total: number } => x !== null),
    [qtys, products]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const base = q
      ? products.filter((p) => p.name.toLowerCase().includes(q))
      : [...products];
    // Selected products float to the top so the current basket stays visible.
    return base.sort((a, b) => Number((qtys[b.id] ?? 0) > 0) - Number((qtys[a.id] ?? 0) > 0) || a.name.localeCompare(b.name));
  }, [products, query, qtys]);

  const subtotal = lines.reduce((sum, l) => sum + l.total, 0);
  const deliveryFee = quote?.deliveryFee ?? 0;
  const grandTotal = subtotal + deliveryFee + (fee ?? 0);
  const itemCount = lines.reduce((sum, l) => sum + l.qty, 0);
  const hasOutOfStock = lines.some((l) => l.product.inStock === false);

  function setQty(id: string, qty: number) {
    setQtys((prev) => {
      const next = { ...prev };
      if (qty <= 0) delete next[id];
      else next[id] = qty;
      return next;
    });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const user = getStoredUser();
    if (!user) {
      router.push(`/login?next=${encodeURIComponent("/grocery/emergency")}`);
      return;
    }
    if (!lines.length) {
      setError(t("cartEmpty"));
      return;
    }
    if (hasOutOfStock) {
      setError(t("cartHasOutOfStock"));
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

    setSubmitting(true);
    setError("");
    try {
      // Today, ASAP: ~2h from now so the admin sees a realistic target time.
      const scheduledFor = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
      const order = await apiPost<{ id: string }>("/api/orders", {
        userId: user.id,
        module: "GROCERY",
        channel: "WEB",
        items: lines.map((l) => ({ productId: l.product.id, quantity: l.qty })),
        address: address.trim(),
        note: note.trim(),
        scheduledFor,
        paymentTiming: "PAY_NOW",
        isEmergency: true,
      });
      router.push(`/pay/${order.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("actionFailed"));
      setSubmitting(false);
    }
  }

  const unitLabel = (unit: string) => UNIT_LABELS[unit] ?? unit;

  if (loading) {
    return (
      <div className="account-loading account-loading--inline">
        <div className="account-loading__spinner" aria-hidden />
        <p>{t("loading")}</p>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="checkout-page checkout-page--green" data-testid="emergency-order-page">
        <div className="checkout-empty">
          <div className="checkout-empty__icon" aria-hidden>
            🚨
          </div>
          <h2>{t("emergencyTitle")}</h2>
          <p>{loadError}</p>
          <div className="checkout-empty__actions">
            <Link href="/grocery/products" className="landing-btn landing-btn--orange">
              {t("navShopGrocery")}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="checkout-page checkout-page--green" data-testid="emergency-order-page">
      <header className="checkout-page__hero">
        <div className="checkout-page__hero-icon checkout-page__hero-icon--green" aria-hidden>
          <span>🚨</span>
        </div>
        <div className="checkout-page__hero-text">
          <p className="checkout-page__eyebrow">{t("emergencyEyebrow")}</p>
          <h1 className="checkout-page__title">{t("emergencyTitle")}</h1>
          <p className="checkout-page__sub">{t("emergencyIntro")}</p>
        </div>
      </header>

      <Link href="/grocery/products" className="checkout-page__back">
        ← {t("navShopGrocery")}
      </Link>

      <form className="checkout-page__form" onSubmit={submit}>
        <section className="checkout-card">
          <header className="checkout-card__head">
            <span className="checkout-card__step">1</span>
            <div>
              <h2>{t("emergencyPickItems")}</h2>
              <p>
                {prefillSource
                  ? `✅ ${prefillSource} · ${t("emergencyTodayLabel")}`
                  : t("emergencyTodayLabel")}
              </p>
            </div>
          </header>

          {prefillSource ? (
            <div className="checkout-package-promo">⚡ {t("emergencyBadge")}</div>
          ) : null}

          {products.length === 0 ? (
            <p className="checkout-empty__note">{t("emergencyEmpty")}</p>
          ) : (
            <>
              <div className="emergency-search">
                <span className="emergency-search__icon" aria-hidden>
                  🔍
                </span>
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("emergencySearchPlaceholder")}
                  data-testid="emergency-search"
                />
              </div>

              {lines.length > 0 ? (
                <div className="emergency-selected">
                  <span className="emergency-selected__title">
                    🧺 {t("emergencySelectedTitle")} · {itemCount}
                  </span>
                <div className="emergency-selected__chips">
                  {lines.map((l) => (
                    <span key={l.product.id} className="emergency-chip">
                      {l.product.name} ×{l.qty}
                    </span>
                  ))}
                </div>
              </div>
              ) : null}

              {filtered.length === 0 ? (
                <p className="checkout-empty__note">{t("emergencySearchNoMatch")}</p>
              ) : (
                <ul className="emergency-grid">
                  {filtered.map((p) => {
                    const qty = qtys[p.id] ?? 0;
                    return (
                      <li key={p.id} className={`emergency-cell${qty > 0 ? " emergency-cell--on" : ""}`}>
                        <div className="emergency-cell__body">
                          <strong className="emergency-cell__name">{p.name}</strong>
                          <span className="emergency-cell__meta">
                            {formatMoney(Number(p.price))} / {unitLabel(p.unit)}
                            {p.inStock === false ? " · ⛔" : ""}
                          </span>
                        </div>
                        <div className="emergency-line__qty" data-testid={`emergency-qty-${p.id}`}>
                          <button
                            type="button"
                            aria-label="-"
                            onClick={() => setQty(p.id, qty - 1)}
                            disabled={qty <= 0}
                          >
                            −
                          </button>
                          <span>{qty}</span>
                          <button
                            type="button"
                            aria-label="+"
                            onClick={() => setQty(p.id, qty + 1)}
                            disabled={p.inStock === false}
                          >
                            +
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </section>

        <section className="checkout-card">
          <header className="checkout-card__head">
            <span className="checkout-card__step">2</span>
            <div>
              <h2>{t("emergencyAddressLabel")}</h2>
              <p>{t("emergencyTodayLabel")}</p>
            </div>
          </header>

          <label className="checkout-field">
            <span className="checkout-field__label">
              {t("address")} <em className="checkout-field__req">*</em>
            </span>
            <div className="checkout-field__wrap">
              <span className="checkout-field__icon" aria-hidden>
                📍
              </span>
              <input
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder={t("checkoutAddressPlaceholder")}
                required
                autoComplete="street-address"
                data-testid="emergency-address"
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
                data-testid="emergency-note"
              />
            </div>
          </label>
        </section>

        <section className="checkout-card">
          <header className="checkout-card__head">
            <span className="checkout-card__step">3</span>
            <div>
              <h2>{t("emergencySummaryTitle")}</h2>
              <p>
                {itemCount} {t("emergencyItemsCount")}
              </p>
            </div>
          </header>
          <div className="checkout-card__subtotal">
            <span>{t("subtotal")}</span>
            <strong>{formatMoney(subtotal)}</strong>
          </div>
          <div className="checkout-card__subtotal">
            <span>{t("deliveryFee")}</span>
            <strong>{quote ? formatMoney(deliveryFee) : "—"}</strong>
          </div>
          <div className="checkout-card__subtotal checkout-card__subtotal--emergency">
            <span>🚨 {t("emergencyFeeLabel")}</span>
            <strong data-testid="emergency-fee">{fee !== null ? formatMoney(fee) : "—"}</strong>
          </div>
          <div className="checkout-card__total">
            <span>{t("total")}</span>
            <strong data-testid="emergency-total">{formatMoney(grandTotal)}</strong>
          </div>
          <p className="checkout-note">{t("paymentAfterConfirm")}</p>

          {error ? (
            <p className="checkout-error" data-testid="emergency-error">
              {error}
            </p>
          ) : null}

          <button
            type="submit"
            className="landing-btn landing-btn--orange landing-btn--full"
            disabled={submitting}
            data-testid="emergency-submit"
          >
            {submitting ? t("emergencySubmitting") : `🚨 ${t("emergencySubmit")}`}
          </button>
        </section>
      </form>
    </div>
  );
}
