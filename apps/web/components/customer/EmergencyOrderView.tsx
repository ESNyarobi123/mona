"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { apiGet, apiPost, getStoredUser } from "../../lib/admin-api";
import { formatMoney, toNumber, UNIT_LABELS } from "../../lib/format";
import { parsePackageItems, unitLabelsRecord, type UnitDefinitionLike } from "@monana/utils";
import { useAppLocale } from "../providers/AppLocaleProvider";
import { categoryEmoji, pageList } from "./GroceryShopView";

type Product = {
  id: string;
  name: string;
  description: string | null;
  imageUrl?: string | null;
  price: string | number;
  unit: string;
  inStock?: boolean;
  categoryId: string | null;
  category?: { id: string; name: string } | null;
};

type Category = { id: string; name: string };

type Quote = {
  subtotal: number;
  deliveryFee: number;
  total: number;
  freeDelivery: boolean;
};

type StoreSubscription = {
  status: string;
  package: { name: string; items: string } | null;
};

const PAGE_SIZE = 12;

type SortKey = "featured" | "price-asc" | "price-desc" | "name";

/**
 * Emergency grocery order (oda ya dharura):
 * customer needs goods TODAY (e.g. guests arrived outside their delivery days).
 * - Grocery-grade shopping UX: debounced search, category rail with counts,
 *   sort, in-stock filter, pagination — all client-side over the full catalog.
 * - Products are picked with quantity steppers (not add-to-cart) so the basket
 *   lives on this page; selected items float to the top of the grid and also
 *   surface in a "Your selection" chip strip.
 * - Charges the admin-editable flat emergency fee on top of items + delivery.
 * - Order is flagged isEmergency; admin gets an instant 🚨 WhatsApp alert.
 */
export function EmergencyOrderView() {
  const { locale, t } = useAppLocale();
  const router = useRouter();
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [unitLabels, setUnitLabels] = useState<Record<string, string>>({});
  const [rawQuery, setRawQuery] = useState("");
  const [query, setQuery] = useState("");
  const [categoryId, setCategoryId] = useState<string | "">("");
  const [sort, setSort] = useState<SortKey>("featured");
  const [inStockOnly, setInStockOnly] = useState(false);
  const [page, setPage] = useState(1);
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

  // ── search debounce + pagination reset ──
  useEffect(() => {
    const id = setTimeout(() => setQuery(rawQuery.trim()), 250);
    return () => clearTimeout(id);
  }, [rawQuery]);

  useEffect(() => {
    setPage(1);
  }, [query, categoryId, sort, inStockOnly]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [catalog, feeData, units] = await Promise.all([
          apiGet<{ products: Product[]; categories: Category[] }>(
            `/api/grocery/store/on-demand?locale=${locale}`
          ),
          apiGet<{ fee: number }>("/api/grocery/emergency-fee"),
          apiGet<UnitDefinitionLike[]>("/api/units?module=GROCERY").catch(() => []),
        ]);
        if (cancelled) return;
        setProducts(catalog.products ?? []);
        setCategories(catalog.categories ?? []);
        setFee(Number(feeData?.fee ?? 0));
        setUnitLabels(unitLabelsRecord(units ?? [], locale));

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
  }, [locale]);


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

  // ── derived: filter, sort, paginate (client-side, like the grocery shop) ──
  const filtered = useMemo(() => {
    const q = query.toLowerCase();
    let list = products;
    if (categoryId) list = list.filter((p) => p.categoryId === categoryId);
    if (q) {
      list = list.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          (p.description ?? "").toLowerCase().includes(q) ||
          (p.category?.name ?? "").toLowerCase().includes(q)
      );
    }
    if (inStockOnly) list = list.filter((p) => p.inStock !== false);
    if (sort === "price-asc") list = [...list].sort((a, b) => toNumber(a.price) - toNumber(b.price));
    else if (sort === "price-desc") list = [...list].sort((a, b) => toNumber(b.price) - toNumber(a.price));
    else if (sort === "name") list = [...list].sort((a, b) => a.name.localeCompare(b.name));
    else {
      // featured: selected items float to the top, then alphabetical
      list = [...list].sort(
        (a, b) =>
          Number((qtys[b.id] ?? 0) > 0) - Number((qtys[a.id] ?? 0) > 0) ||
          a.name.localeCompare(b.name)
      );
    }
    return list;
  }, [products, categoryId, query, inStockOnly, sort, qtys]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const rangeStart = (safePage - 1) * PAGE_SIZE;
  const paged = filtered.slice(rangeStart, rangeStart + PAGE_SIZE);

  const categoryCounts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const p of products) {
      if (p.categoryId) map[p.categoryId] = (p.categoryId ? (map[p.categoryId] ?? 0) + 1 : 0);
    }
    return map;
  }, [products]);

  const hasActiveFilters = Boolean(query) || categoryId !== "" || inStockOnly;

  // ── category rail: edge fades + keep active chip in view ──
  const catRailRef = useRef<HTMLDivElement | null>(null);
  const [catFades, setCatFades] = useState({ left: false, right: false });

  function updateCatFades() {
    const el = catRailRef.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    setCatFades({
      left: el.scrollLeft > 4,
      right: max > 4 && el.scrollLeft < max - 4,
    });
  }

  useEffect(() => {
    updateCatFades();
  }, [categories, locale]);

  useEffect(() => {
    const el = catRailRef.current;
    if (!el) return;
    const active = el.querySelector(".cat-chip--active");
    if (active) active.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
  }, [categoryId]);

  function clearAllFilters() {
    setRawQuery("");
    setQuery("");
    setCategoryId("");
    setInStockOnly(false);
    setSort("featured");
  }

  const lines = useMemo(
    () =>
      Object.entries(qtys)
        .map(([id, qty]) => {
          const p = products.find((x) => x.id === id);
          return p ? { product: p, qty, total: toNumber(p.price) * qty } : null;
        })
        .filter((x): x is { product: Product; qty: number; total: number } => x !== null),
    [qtys, products]
  );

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

  const unitLabel = (unit: string) => unitLabels[unit] ?? UNIT_LABELS[unit] ?? unit;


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
              {/* ── search + sort + availability (like the grocery shop) ── */}
              <div className="shop-controls shop-controls--in-card">
                <div className="shop-search">
                  <svg className="shop-search__icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="2" />
                    <path d="M20 20L16.5 16.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  </svg>
                  <input
                    type="search"
                    value={rawQuery}
                    onChange={(e) => setRawQuery(e.target.value)}
                    placeholder={t("shopSearchPlaceholder")}
                    aria-label={t("shopSearchLabel")}
                    autoComplete="off"
                    data-testid="emergency-search"
                  />
                  {rawQuery ? (
                    <button
                      type="button"
                      className="shop-search__clear"
                      onClick={() => setRawQuery("")}
                      aria-label={t("shopSearchClear")}
                    >
                      ×
                    </button>
                  ) : null}
                </div>

                <label className="shop-sort">
                  <span className="shop-sort__label">{t("shopSortLabel")}</span>
                  <select
                    value={sort}
                    onChange={(e) => setSort(e.target.value as SortKey)}
                    aria-label={t("shopSortLabel")}
                    data-testid="emergency-sort"
                  >
                    <option value="featured">{t("shopSortFeatured")}</option>
                    <option value="price-asc">{t("shopSortPriceLow")}</option>
                  </select>
                </label>

                <label className="shop-switch">
                  <input
                    type="checkbox"
                    checked={inStockOnly}
                    onChange={(e) => setInStockOnly(e.target.checked)}
                    data-testid="emergency-instock"
                  />
                  <span className="shop-switch__track" aria-hidden="true">
                    <span className="shop-switch__thumb" />
                  </span>
                  <span className="shop-switch__text">{t("shopInStockOnly")}</span>
                </label>
              </div>

              {/* ── category rail ── */}
              {categories.length > 0 ? (
                <div className="cat-filter cat-filter--in-card">
                  <div className="cat-filter__head">
                    <p className="cat-filter__label">{t("categories")}</p>
                    {categoryId ? (
                      <button type="button" className="cat-filter__reset" onClick={() => setCategoryId("")}>
                        {t("shopClearAll")}
                      </button>
                    ) : null}
                  </div>
                  <div
                    ref={catRailRef}
                    className={`cat-filter__rail${catFades.left ? " cat-filter__rail--fade-left" : ""}${
                      catFades.right ? " cat-filter__rail--fade-right" : ""
                    }`}
                    role="group"
                    aria-label={t("categories")}
                    onScroll={updateCatFades}
                  >
                    <button
                      type="button"
                      className={`cat-chip ${categoryId === "" ? "cat-chip--active" : ""}`}
                      onClick={() => setCategoryId("")}
                    >
                      <span className="cat-chip__emoji" aria-hidden>
                        🛍️
                      </span>
                      {t("all")}
                      <span className="cat-chip__count">{products.length}</span>
                    </button>
                    {categories.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        className={`cat-chip ${categoryId === c.id ? "cat-chip--active" : ""}`}
                        onClick={() => setCategoryId(c.id)}
                      >
                        <span className="cat-chip__emoji" aria-hidden>
                          {categoryEmoji(c.name)}
                        </span>
                        {c.name}
                        {typeof categoryCounts[c.id] === "number" ? (
                          <span className="cat-chip__count">{categoryCounts[c.id]}</span>
                        ) : null}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* ── active filters + result count ── */}
              {hasActiveFilters ? (
                <div className="shop-active shop-active--in-card" aria-live="polite">
                  <span className="shop-active__label">
                    {t("shopActive")} ({filtered.length}):
                  </span>
                  {query ? (
                    <button type="button" className="shop-pill" onClick={() => setRawQuery("")}>
                      “{query}” ×
                    </button>
                  ) : null}
                  {categoryId ? (
                    <button type="button" className="shop-pill" onClick={() => setCategoryId("")}>
                      {categories.find((c) => c.id === categoryId)?.name ?? ""} ×
                    </button>
                  ) : null}
                  {inStockOnly ? (
                    <button type="button" className="shop-pill" onClick={() => setInStockOnly(false)}>
                      {t("shopInStockOnly")} ×
                    </button>
                  ) : null}
                  <button type="button" className="shop-clear" onClick={clearAllFilters}>
                    {t("shopClearAll")}
                  </button>
                </div>
              ) : null}
              {!loading && !error && filtered.length > 0 ? (
                <p className="shop-meta shop-meta--in-card">
                  {t("shopShowing")} <b>{rangeStart + 1}–{rangeStart + paged.length}</b> {t("shopOf")}{" "}
                  <b>{filtered.length}</b> {t("shopProductWord")}
                </p>
              ) : null}

              {/* ── basket chips ── */}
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

              {/* ── product grid ── */}
              {filtered.length === 0 ? (
                <div className="shop-empty shop-empty--in-card">
                  <span className="shop-empty__icon" aria-hidden>
                    🔍
                  </span>
                  <h3>{t("shopNoMatchTitle")}</h3>
                  <p>{t("shopNoMatchSub")}</p>
                  <button type="button" className="landing-btn landing-btn--orange" onClick={clearAllFilters}>
                    {t("shopClearAll")}
                  </button>
                </div>
              ) : (
                <ul className="emergency-grid">
                  {paged.map((p) => {
                    const qty = qtys[p.id] ?? 0;
                    const oos = p.inStock === false;
                    return (
                      <li
                        key={p.id}
                        className={`emergency-cell${qty > 0 ? " emergency-cell--on" : ""}${oos ? " emergency-cell--oos" : ""}`}
                      >
                        {p.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img className="emergency-cell__thumb" src={p.imageUrl} alt="" loading="lazy" />
                        ) : (
                          <span className="emergency-cell__thumb emergency-cell__thumb--icon" aria-hidden>
                            🥬
                          </span>
                        )}
                        <div className="emergency-cell__body">
                          <strong className="emergency-cell__name">{p.name}</strong>
                          <span className="emergency-cell__meta">
                            {formatMoney(toNumber(p.price))} / {unitLabel(p.unit)}
                            {oos ? ` · ${t("outOfStock")}` : ""}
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
                            disabled={oos}
                          >
                            +
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}

              {/* ── pagination (like the grocery shop) ── */}
              {totalPages > 1 ? (
                <nav className="shop-pagination shop-pagination--in-card" aria-label="Pagination">
                  <button
                    type="button"
                    className="shop-pagination__btn shop-pagination__btn--arrow"
                    onClick={() => setPage(safePage - 1)}
                    disabled={safePage <= 1}
                    aria-label={t("shopPrevPage")}
                  >
                    ‹
                  </button>
                  {pageList(safePage, totalPages).map((item, i) =>
                    item === "dots" ? (
                      <span key={`d${i}`} className="shop-pagination__dots" aria-hidden>
                        …
                      </span>
                    ) : (
                      <button
                        key={item}
                        type="button"
                        className={`shop-pagination__btn${item === safePage ? " shop-pagination__btn--active" : ""}`}
                        onClick={() => setPage(item)}
                        aria-label={`${t("shopGoToPage")} ${item}`}
                        aria-current={item === safePage ? "page" : undefined}
                      >
                        {item}
                      </button>
                    )
                  )}
                  <button
                    type="button"
                    className="shop-pagination__btn shop-pagination__btn--arrow"
                    onClick={() => setPage(safePage + 1)}
                    disabled={safePage >= totalPages}
                    aria-label={t("shopNextPage")}
                  >
                    ›
                  </button>
                </nav>
              ) : null}
              {totalPages > 1 ? (
                <p className="shop-pagination__meta">
                  {t("shopPage")} {safePage} {t("shopOf")} {totalPages}
                </p>
              ) : null}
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

          {lines.length === 0 ? (
            <p className="checkout-empty__note">{t("cartEmpty")}</p>
          ) : (
            <ul className="emergency-lines">
              {lines.map((l) => (
                <li key={l.product.id} className="emergency-line">
                  <span className="emergency-line__name">
                    {l.product.name}
                    <em className="emergency-line__qty-note">
                      {" "}
                      × {l.qty} {unitLabel(l.product.unit)}
                    </em>
                  </span>
                  <span className="emergency-line__amount">{formatMoney(l.total)}</span>
                </li>
              ))}
            </ul>
          )}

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
          <div className="checkout-card__subtotal checkout-card__total" data-testid="emergency-total">
            <span>{t("total")}</span>
            <strong>{formatMoney(grandTotal)}</strong>
          </div>
          <p className="checkout-note">{t("paymentAfterConfirm")}</p>

          {error ? (
            <p className="checkout-error" role="alert" data-testid="emergency-error">
              {error}
            </p>
          ) : null}

          <button
            type="submit"
            className="landing-btn landing-btn--orange landing-btn--full"
            disabled={submitting || lines.length === 0 || hasOutOfStock}
            data-testid="emergency-submit"
          >
            {submitting ? t("emergencySubmitting") : `🚨 ${t("emergencySubmit")} · ${formatMoney(grandTotal)}`}
          </button>
        </section>
      </form>
    </div>
  );
}
