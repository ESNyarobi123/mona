"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { apiGet, apiPost, getStoredUser } from "../../lib/admin-api";
import { formatMoney } from "../../lib/format";
import { unitLabel, MIN_GROCERY_MEMBERSHIP_DISTINCT_PRODUCTS } from "@monana/utils";
import { useAppLocale } from "../providers/AppLocaleProvider";
import { GroceryDeliverySlotPicker } from "./GroceryDeliverySlotPicker";

type Plan = {
  id: "WEEKLY" | "MONTHLY";
  title: string;
  label: string;
  discountPercent: number;
  freeDelivery: boolean;
  badge: string | null;
};

type Product = {
  id: string;
  name: string;
  description?: string | null;
  price: string | number;
  unit: string;
  inStock?: boolean;
  categoryId: string | null;
  category?: { name?: string | null } | null;
};

type DeliverySlot = {
  date: string;
  dayOfWeek: number;
  label: string;
  deliveryAt: string;
  weekLabel: string;
};

type Setup = {
  plans: Plan[];
  deliveryDays: {
    weekly: DeliverySlot[];
    monthly: { hint: string; recurring: { value: number; label: string }[] };
  };
  products: Product[];
  categories: { id: string; name: string }[];
  rules?: { minDistinctProducts?: number; minBasketItems?: number };
};

type BasketLine = { productId: string; quantity: number };

type StorePackage = {
  id: string;
  name: string;
  description: string | null;
  kind: string;
  items: { productId: string; quantity: number }[];
};

type Preview = {
  planLabel: string;
  items: { name: string; quantity: number; lineTotal: number }[];
  pricing: {
    subtotal: number;
    discountAmount: number;
    discountPercent: number;
    deliveryFee: number;
    total: number;
    freeDelivery: boolean;
  };
  message: string;
};

const STEPS_CUSTOM = ["plan", "day", "basket", "confirm"] as const;
const STEPS_PACKAGE = ["day", "basket", "confirm"] as const;
type Step = (typeof STEPS_CUSTOM)[number];

function planFromKind(kind: string): "WEEKLY" | "MONTHLY" {
  return kind === "MONTHLY_PANTRY" ? "MONTHLY" : "WEEKLY";
}

function basketFromItems(items: { productId: string; quantity: number }[]) {
  return Object.fromEntries(items.map((item) => [item.productId, item.quantity]));
}

function parsePackageItems(raw: unknown): { productId: string; quantity: number }[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((row): row is { productId: string; quantity: number } => {
      return Boolean(row && typeof row === "object" && "productId" in row && "quantity" in row);
    })
    .map((row) => ({ productId: row.productId, quantity: Number(row.quantity) }));
}

export function MembershipEnrollView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const packageId = searchParams.get("packageId");
  const { locale, t } = useAppLocale();
  const user = getStoredUser();
  const [step, setStep] = useState<Step>("plan");
  const [setup, setSetup] = useState<Setup | null>(null);
  const [selectedPackage, setSelectedPackage] = useState<StorePackage | null>(null);
  const [minBasket, setMinBasket] = useState<Record<string, number>>({});
  const [plan, setPlan] = useState<"WEEKLY" | "MONTHLY" | null>(null);
  const [dayWeek, setDayWeek] = useState<number | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<string | null>(null);
  const [basket, setBasket] = useState<Record<string, number>>({});
  const [basketSearch, setBasketSearch] = useState("");
  const [address, setAddress] = useState("");
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const activeSteps = selectedPackage ? STEPS_PACKAGE : STEPS_CUSTOM;

  useEffect(() => {
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError("");
      try {
        if (user) {
          const subs = await apiGet<{ status: string }[]>(
            `/api/grocery/subscriptions?userId=${user.id}`
          );
          if (subs.some((s) => s.status === "PENDING_PAYMENT")) {
            router.replace("/account/subscription");
            return;
          }
        }

        const setupData = await apiGet<Setup>(`/api/grocery/store/membership?locale=${locale}`);
        if (cancelled) return;
        setSetup(setupData);

        if (packageId) {
          const pkg = await apiGet<StorePackage>(`/api/grocery/packages/${packageId}`);
          if (cancelled) return;
          const items = parsePackageItems(pkg.items);
          if (!items.length) {
            throw new Error(t("packageNoItems"));
          }
          const baseBasket = basketFromItems(items);
          setSelectedPackage({ ...pkg, items });
          setMinBasket(baseBasket);
          setBasket(baseBasket);
          setPlan(planFromKind(pkg.kind));
          setStep("day");
        } else {
          setSelectedPackage(null);
          setMinBasket({});
          setStep("plan");
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : t("loadFailed"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [locale, packageId, t]);

  const basketLines: BasketLine[] = useMemo(
    () =>
      Object.entries(basket)
        .filter(([, q]) => q > 0)
        .map(([productId, quantity]) => ({ productId, quantity })),
    [basket]
  );

  const minDistinctProducts =
    setup?.rules?.minDistinctProducts ?? MIN_GROCERY_MEMBERSHIP_DISTINCT_PRODUCTS;
  const distinctBasketCount = basketLines.length;
  const membershipBasketReady = distinctBasketCount >= minDistinctProducts;

  const filteredProducts = useMemo(() => {
    const products = setup?.products ?? [];
    const q = basketSearch.trim().toLowerCase();
    if (!q) return products;
    return products.filter((p) =>
      [p.name, p.description ?? "", p.category?.name ?? ""].some((text) =>
        text.toLowerCase().includes(q)
      )
    );
  }, [setup, basketSearch]);

  useEffect(() => {
    if (!setup || plan !== "WEEKLY") return;
    if (!selectedSlot && setup.deliveryDays.weekly[0]) {
      setSelectedSlot(setup.deliveryDays.weekly[0].date);
    }
  }, [setup, plan, selectedSlot]);

  const stepIndex = activeSteps.indexOf(step as (typeof STEPS_PACKAGE)[number]);

  function setQty(productId: string, delta: number) {
    const product = setup?.products.find((p) => p.id === productId);
    if (delta > 0 && product?.inStock === false) return;
    setBasket((prev) => {
      const floor = minBasket[productId] ?? 0;
      const next = Math.max(floor, (prev[productId] ?? 0) + delta);
      if (next === 0) {
        const { [productId]: _, ...rest } = prev;
        return rest;
      }
      return { ...prev, [productId]: next };
    });
  }

  async function loadPreview() {
    if (!plan || basketLines.length === 0) return;
    const data = await apiPost<Preview>(`/api/grocery/store/membership/preview?locale=${locale}`, {
      plan,
      defaultBasket: basketLines,
      ...(selectedPackage ? { packageId: selectedPackage.id } : {}),
    });
    setPreview(data);
  }

  async function onContinue() {
    setError("");
    if (step === "plan") {
      if (!plan) {
        setError(t("choosePlan"));
        return;
      }
      setStep("day");
      return;
    }
    if (step === "day") {
      if (plan === "WEEKLY" && !selectedSlot) {
        setError(t("pickDeliverySlot"));
        return;
      }
      if (plan === "MONTHLY" && dayWeek == null) {
        setError(t("pickWeekday"));
        return;
      }
      setStep("basket");
      return;
    }
    if (step === "basket") {
      if (basketLines.length === 0) {
        setError(t("pickProducts"));
        return;
      }
      if (!membershipBasketReady) {
        setError(
          t("membershipMinProductsRequired").replace("{min}", String(minDistinctProducts))
        );
        return;
      }
      try {
        await loadPreview();
        setStep("confirm");
      } catch (err) {
        setError(err instanceof Error ? err.message : t("actionFailed"));
      }
      return;
    }
  }

  async function onEnroll() {
    if (!user || !plan || basketLines.length === 0 || address.trim().length < 3) {
      setError(t("validAddress"));
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const result = await apiPost<{
        firstOrder?: { id: string } | null;
        checkoutIntentId?: string;
        subscription: { id: string };
      }>("/api/grocery/store/membership", {
        userId: user.id,
        plan,
        address: address.trim(),
        channel: "WEB",
        preferredDayOfWeek: plan === "MONTHLY" ? dayWeek ?? undefined : undefined,
        scheduledDeliveryDate: plan === "WEEKLY" ? selectedSlot ?? undefined : undefined,
        defaultBasket: basketLines,
        ...(selectedPackage ? { packageId: selectedPackage.id } : {}),
        note: note.trim() || undefined,
        startNow: false,
      });
      const payId = result.checkoutIntentId ?? result.firstOrder?.id;
      if (payId) {
        router.push(`/pay/${payId}`);
      } else {
        router.push("/account/subscription");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("actionFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  function goBack() {
    const prev = activeSteps[stepIndex - 1];
    if (prev) setStep(prev);
  }

  if (loading) {
    return (
      <div className="account-loading account-loading--inline">
        <div className="account-loading__spinner" aria-hidden />
        <p>{t("loadingMembership")}</p>
      </div>
    );
  }

  return (
    <div className="enroll-page">
      <header className="account-page-head">
        <div>
          <Link href="/account/subscription" className="order-detail-page__back">
            ← {t("back")}
          </Link>
          <h1 className="account-page-head__title">{t("enrollTitle")}</h1>
          {selectedPackage ? (
            <p className="account-page-head__sub">
              {t("enrollPackageSelected").replace("{name}", selectedPackage.name)}
            </p>
          ) : null}
        </div>
      </header>

      <div className="enroll-steps" aria-label={t("enrollProgress")}>
        {activeSteps.map((s, i) => (
          <span
            key={s}
            className={`enroll-steps__item ${i <= stepIndex ? "enroll-steps__item--done" : ""} ${i === stepIndex ? "enroll-steps__item--active" : ""}`}
          >
            {i + 1}
          </span>
        ))}
      </div>

      {error ? <p className="auth-form__error">{error}</p> : null}

      {step === "plan" && setup ? (
        <section className="enroll-panel">
          <h2>{t("enrollStepPlan")}</h2>
          <div className="enroll-plans">
            {setup.plans.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`enroll-plan-card ${plan === p.id ? "enroll-plan-card--active" : ""}`}
                onClick={() => setPlan(p.id)}
              >
                <strong>{p.title}</strong>
                <span>{p.label}</span>
                {p.badge ? <small className="enroll-plan-card__badge">{p.badge}</small> : null}
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {step === "day" && setup && plan ? (
        <section className="enroll-panel">
          <h2>{t("enrollStepDay")}</h2>
          {plan === "WEEKLY" ? (
            <>
              <p className="enroll-panel__hint">{t("enrollWeeklySlotHint")}</p>
              <GroceryDeliverySlotPicker
                slots={setup.deliveryDays.weekly.map((slot) => ({
                  ...slot,
                  deliveryAt: slot.deliveryAt ?? slot.date,
                }))}
                value={
                  setup.deliveryDays.weekly.find((s) => s.date === selectedSlot)?.deliveryAt ??
                  selectedSlot ??
                  ""
                }
                onChange={(deliveryAt) => {
                  const slot = setup.deliveryDays.weekly.find((s) => s.deliveryAt === deliveryAt);
                  setSelectedSlot(slot?.date ?? deliveryAt);
                }}
                emptyLabel={t("noDeliverySlots")}
              />
            </>
          ) : (
            <>
              <p className="enroll-panel__hint">{setup.deliveryDays.monthly.hint}</p>
              <div className="enroll-day-grid">
                {setup.deliveryDays.monthly.recurring.map((d) => (
                  <button
                    key={d.value}
                    type="button"
                    className={`enroll-day-btn ${dayWeek === d.value ? "enroll-day-btn--active" : ""}`}
                    onClick={() => setDayWeek(d.value)}
                  >
                    {d.label}
                  </button>
                ))}
              </div>
            </>
          )}
        </section>
      ) : null}

      {step === "basket" && setup ? (
        <section className="enroll-panel">
          <h2>{t("enrollStepBasket")}</h2>
          {selectedPackage ? <p className="enroll-panel__hint">{t("enrollPackageHint")}</p> : null}
          <div
            className={`enroll-basket-progress${membershipBasketReady ? " enroll-basket-progress--ready" : ""}`}
          >
            <p className="enroll-basket-progress__label">
              {t("membershipDistinctProgress")
                .replace("{n}", String(distinctBasketCount))
                .replace("{min}", String(minDistinctProducts))}
            </p>
            {!membershipBasketReady ? (
              <>
                <p className="enroll-panel__hint enroll-basket-progress__hint">
                  {t("membershipMinProductsRequired").replace("{min}", String(minDistinctProducts))}
                </p>
                <Link href="/grocery/products" className="landing-btn landing-btn--ghost enroll-basket-progress__cta">
                  {t("membershipShopOnDemand")} →
                </Link>
              </>
            ) : null}
          </div>
          <div className="enroll-basket-search">
            <input
              type="search"
              value={basketSearch}
              onChange={(e) => setBasketSearch(e.target.value)}
              placeholder={t("basketSearchPlaceholder")}
              aria-label={t("basketSearchLabel")}
              data-testid="basket-product-search"
              autoComplete="off"
            />
          </div>
          {basketSearch.trim() && filteredProducts.length === 0 ? (
            <p className="enroll-panel__hint">{t("basketNoProductsMatch")}</p>
          ) : null}
          <ul className="enroll-products">
            {filteredProducts.map((p) => {
              const qty = basket[p.id] ?? 0;
              const minQty = minBasket[p.id] ?? 0;
              const canReduce = qty > minQty;
              const outOfStock = p.inStock === false;
              return (
                <li
                  key={p.id}
                  className={`enroll-product ${minQty > 0 ? "enroll-product--base" : ""}${outOfStock ? " enroll-product--oos" : ""}`}
                >
                  <div>
                    <strong>{p.name}</strong>
                    {outOfStock ? <small className="enroll-product__oos-tag">{t("outOfStock")}</small> : null}
                    {minQty > 0 ? <small className="enroll-product__base-tag">{t("packageBaseItem")}</small> : null}
                    <small>
                      {formatMoney(p.price)} / {unitLabel(p.unit, locale)}
                    </small>
                  </div>
                  <div className="enroll-product__qty">
                    <button
                      type="button"
                      onClick={() => setQty(p.id, -1)}
                      disabled={!canReduce}
                      aria-label={t("reduceQty")}
                    >
                      −
                    </button>
                    <span>{qty}</span>
                    <button
                      type="button"
                      onClick={() => setQty(p.id, 1)}
                      disabled={outOfStock}
                      aria-label={t("addQty")}
                    >
                      +
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {step === "confirm" ? (
        <section className="enroll-panel">
          <h2>{t("enrollStepAddress")}</h2>
          <label className="profile-field">
            <span className="profile-field__label">
              {t("address")} *
            </span>
            <textarea
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder={t("addressPlaceholder")}
              rows={3}
              required
              minLength={3}
            />
          </label>
          <label className="profile-field">
            <span className="profile-field__label">{t("noteOptional")}</span>
            <input value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          {preview ? (
            <div className="enroll-preview">
              <h3>{preview.planLabel}</h3>
              <ul>
                {preview.items.map((line, i) => (
                  <li key={i}>
                    {line.name} ×{line.quantity} — {formatMoney(line.lineTotal)}
                  </li>
                ))}
              </ul>
              <p className="enroll-preview__total">
                <strong>{formatMoney(preview.pricing.total)}</strong>
              </p>
              <p className="enroll-preview__msg">{preview.message}</p>
            </div>
          ) : null}
        </section>
      ) : null}

      <footer className="enroll-footer">
        {stepIndex > 0 ? (
          <button
            type="button"
            className="landing-btn landing-btn--ghost"
            onClick={goBack}
            disabled={submitting}
          >
            {t("back")}
          </button>
        ) : (
          <span />
        )}
        {step === "confirm" ? (
          <button
            type="button"
            className="landing-btn landing-btn--orange"
            onClick={onEnroll}
            disabled={submitting}
          >
            {submitting ? t("enrolling") : t("confirmEnroll")}
          </button>
        ) : (
          <button
            type="button"
            className="landing-btn landing-btn--orange"
            onClick={onContinue}
            disabled={step === "basket" && basketLines.length > 0 && !membershipBasketReady}
          >
            {t("continue")}
          </button>
        )}
      </footer>
    </div>
  );
}
