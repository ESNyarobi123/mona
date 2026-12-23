"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { apiGet, getStoredUser } from "../../lib/admin-api";
import { CartNavButton } from "./CartNavButton";
import { HotProductsRail } from "./HotProductsRail";
import { addToCart } from "../../lib/cart";
import { formatMoney, PACKAGE_KIND_LABELS, toNumber, UNIT_LABELS } from "../../lib/format";
import { appOrigin } from "../../lib/share";
import { computePackagePricing, unitLabelsRecord, type UnitDefinitionLike } from "@monana/utils";
import { useAppLocale } from "../providers/AppLocaleProvider";
import { WhatsAppShareLink } from "./WhatsAppShareLink";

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

type Package = {
  id: string;
  name: string;
  description: string | null;
  promoLabel?: string | null;
  kind: string;
  price: string | number;
  items: unknown;
  discountPercent: string | number;
  freeDelivery: boolean;
  deliveriesPerMonth: number;
  orderCutoffHours?: number;
};

type Tab = "products" | "packages";

type HotItem = {
  id: string;
  name: string;
  price: number;
  unit: string;
  badge?: string | null;
  imageUrl?: string | null;
  productId?: string;
  inStock?: boolean;
};

type SortKey = "featured" | "price-asc" | "price-desc" | "name";

const PAGE_SIZE = 24;

export function pageList(current: number, total: number): (number | "dots")[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages = new Set<number>([1, 2, total - 1, total, current - 1, current, current + 1]);
  const sorted = [...pages].filter((p) => p >= 1 && p <= total).sort((a, b) => a - b);
  const out: (number | "dots")[] = [];
  let prev = 0;
  for (const p of sorted) {
    if (prev && p - prev > 1) out.push("dots");
    out.push(p);
    prev = p;
  }
  return out;
}

export function categoryEmoji(name: string): string {
  const n = name.toLowerCase();
  if (n.includes("baby") || n.includes("infant")) return "🍼";
  if (n.includes("bakery") || n.includes("snack") || n.includes("bread")) return "🍞";
  if (n.includes("beverage") || n.includes("drink") || n.includes("juice")) return "🥤";
  if (n.includes("canned") || n.includes("preserved")) return "🥫";
  if (n.includes("cooking") || n.includes("oil") || n.includes("sauce")) return "🫙";
  if (n.includes("dairy") || n.includes("milk")) return "🥛";
  if (n.includes("produce") || n.includes("vegetable") || n.includes("fruit")) return "🥬";
  if (n.includes("household") || n.includes("clean")) return "🧼";
  if (n.includes("nut") || n.includes("seed") || n.includes("dried")) return "🥜";
  if (n.includes("pantry") || n.includes("grain")) return "🌾";
  if (n.includes("protein") || n.includes("legume") || n.includes("meat")) return "🍗";
  if (n.includes("diet") || n.includes("health")) return "🌿";
  return "🏷️";
}

export function GroceryShopView({ initialTab = "products" }: { initialTab?: Tab }) {
  const { t, locale } = useAppLocale();
  const [tab, setTab] = useState<Tab>(initialTab);
  const [hot, setHot] = useState<HotItem[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [packages, setPackages] = useState<Package[]>([]);
  const [unitLabels, setUnitLabels] = useState<Record<string, string>>({});
  const [categoryId, setCategoryId] = useState<string | "">("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [added, setAdded] = useState<string | null>(null);

  // ── search / filters / pagination state ──
  const [rawQuery, setRawQuery] = useState("");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("featured");
  const [inStockOnly, setInStockOnly] = useState(false);
  const [page, setPage] = useState(1);

  useEffect(() => {
    const id = setTimeout(() => setQuery(rawQuery.trim()), 250);
    return () => clearTimeout(id);
  }, [rawQuery]);

  useEffect(() => {
    setPage(1);
  }, [query, categoryId, sort, inStockOnly]);

  useEffect(() => {
    let cancelled = false;
    apiGet<UnitDefinitionLike[]>("/api/units?module=GROCERY")
      .then((units) => {
        if (!cancelled) setUnitLabels(unitLabelsRecord(units, locale));
      })
      .catch(() => {
        if (!cancelled) setUnitLabels({});
      });
    return () => {
      cancelled = true;
    };
  }, [locale]);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError("");
      try {
        if (tab === "products") {
          // Full catalog once — search/category/sort/pagination are instant client-side.
          const data = await apiGet<{ products: Product[]; categories: Category[] }>(
            `/api/grocery/store/on-demand?locale=${locale}`
          );
          if (cancelled) return;
          setProducts(data.products);
          setCategories(data.categories);
        } else {
          const list = await apiGet<Package[]>("/api/grocery/packages");
          if (cancelled) return;
          setPackages(list);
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
  }, [tab, locale]);

  function handleAdd(p: Product) {
    if (p.inStock === false) return;
    addToCart({
      module: "GROCERY",
      productId: p.id,
      name: p.name,
      price: toNumber(p.price),
      unit: p.unit,
      quantity: 1,
    });
    setAdded(p.id);
    setTimeout(() => setAdded(null), 1200);
  }

  function packageItemCount(items: unknown) {
    return Array.isArray(items) ? items.length : 0;
  }

  // ── derived: filter, sort, paginate (products tab) ──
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
    return list;
  }, [products, categoryId, query, inStockOnly, sort]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const rangeStart = (safePage - 1) * PAGE_SIZE;
  const paged = filtered.slice(rangeStart, rangeStart + PAGE_SIZE);

  const categoryCounts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const p of products) {
      if (p.categoryId) map[p.categoryId] = (map[p.categoryId] ?? 0) + 1;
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
  }

  return (
    <div className="store-page">
      <header className="store-page__head">
        <div>
          <p className="store-page__eyebrow">Monana Market</p>
          <h1 className="store-page__title">{t("groceryShopTitle")}</h1>
          <p className="store-page__sub">{t("groceryShopSub")}</p>
        </div>
        <CartNavButton variant="pill" />
      </header>

      <div className="store-toolbar">
        <div className="store-tabs store-tabs--segmented" role="tablist" aria-label="Aina ya ununuzi">
          <button
            type="button"
            role="tab"
            className={`store-tab store-tab--segment ${tab === "products" ? "store-tab--active" : ""}`}
            aria-selected={tab === "products"}
            onClick={() => setTab("products")}
          >
            <span className="store-tab__icon" aria-hidden>
              🛒
            </span>
            <span>{t("products")}</span>
          </button>
          <button
            type="button"
            role="tab"
            className={`store-tab store-tab--segment ${tab === "packages" ? "store-tab--active" : ""}`}
            aria-selected={tab === "packages"}
            onClick={() => setTab("packages")}
          >
            <span className="store-tab__icon" aria-hidden>
              📦
            </span>
            <span>{t("packages")}</span>
          </button>
        </div>

        {tab === "products" ? (
          <>
            {/* ── search + sort + availability ── */}
            <div className="shop-controls">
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
                />
                <span className="shop-switch__track" aria-hidden="true">
                  <span className="shop-switch__thumb" />
                </span>
                <span className="shop-switch__text">{t("shopInStockOnly")}</span>
              </label>
            </div>

            {/* ── category rail ── */}
            {categories.length > 0 ? (
              <div className="cat-filter">
                <div className="cat-filter__head">
                  <p className="cat-filter__label">{t("categories")}</p>
                  {categoryId ? (
                    <button
                      type="button"
                      className="cat-filter__reset"
                      onClick={() => setCategoryId("")}
                    >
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
              <div className="shop-active" aria-live="polite">
                <span className="shop-active__label">
                  {t("shopActive")} ({filtered.length}):
                </span>
                {query ? (
                  <button type="button" className="shop-pill" onClick={() => setRawQuery("")}>
                    “{query}” ×
                  </button>
                ) : null}
                {categoryId ? (
                  <button
                    type="button"
                    className="shop-pill"
                    onClick={() => setCategoryId("")}
                  >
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
              <p className="shop-meta">
                {t("shopShowing")} <b>{rangeStart + 1}–{rangeStart + paged.length}</b> {t("shopOf")}{" "}
                <b>{filtered.length}</b> {t("shopProductWord")}
              </p>
            ) : null}
          </>
        ) : null}
      </div>

      {error ? <p className="auth-form__error">{error}</p> : null}

      {loading ? (
        <div className="account-loading account-loading--inline">
          <div className="account-loading__spinner" aria-hidden />
          <p>{t("loading")}</p>
        </div>
      ) : tab === "products" ? (
        <>
          {hot.length > 0 ? (
            <HotProductsRail
              title={t("hotRailTitle")}
              subtitle={t("hotRailSub")}
              items={hot}
              accent="green"
              canAdd
              addedId={added}
              onAdd={(productId) => {
                const p = products.find((x) => x.id === productId);
                if (p) {
                  if (p.inStock !== false) handleAdd(p);
                  return;
                }
                const pick = hot.find((h) => (h.productId ?? h.id) === productId);
                if (pick && pick.inStock !== false) {
                  handleAdd({
                    id: productId,
                    name: pick.name,
                    description: null,
                    price: pick.price,
                    unit: pick.unit,
                    categoryId: null,
                    inStock: pick.inStock,
                  });
                }
              }}
            />
          ) : null}

          {filtered.length === 0 ? (
            products.length === 0 ? (
              <div className="account-empty">
                <span aria-hidden>🛒</span>
                <p>{t("noProductsCategory")}</p>
              </div>
            ) : (
              <div className="shop-empty">
                <span className="shop-empty__icon" aria-hidden>
                  🔍
                </span>
                <h3>{t("shopNoMatchTitle")}</h3>
                <p>{t("shopNoMatchSub")}</p>
                <button type="button" className="landing-btn landing-btn--orange" onClick={clearAllFilters}>
                  {t("shopClearAll")}
                </button>
              </div>
            )
          ) : (
            <>
              <div className="store-grid">
                {paged.map((p) => {
                  const outOfStock = p.inStock === false;
                  return (
                    <article key={p.id} className={`store-card${outOfStock ? " store-card--oos" : ""}`}>
                      {outOfStock ? (
                        <span className="store-card__badge store-card__badge--oos">{t("outOfStock")}</span>
                      ) : null}
                      {p.imageUrl ? (
                        <div className="store-card__media">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={p.imageUrl} alt={p.name} loading="lazy" />
                        </div>
                      ) : (
                        <div className="store-card__icon" aria-hidden>
                          🥬
                        </div>
                      )}
                      <h3>{p.name}</h3>
                      {p.description ? <p className="store-card__desc">{p.description}</p> : null}
                      {p.category ? <span className="store-card__cat">{p.category.name}</span> : null}
                      <p className="store-card__price">
                        {formatMoney(p.price)}
                        <small> / {unitLabels[p.unit] ?? UNIT_LABELS[p.unit] ?? p.unit}</small>
                      </p>
                      <button
                        type="button"
                        className="landing-btn landing-btn--orange store-card__btn"
                        onClick={() => handleAdd(p)}
                        disabled={outOfStock}
                        aria-disabled={outOfStock}
                      >
                        {outOfStock ? t("outOfStock") : added === p.id ? t("addedToCart") : t("addToCart")}
                      </button>
                    </article>
                  );
                })}
              </div>

              {totalPages > 1 ? (
                <nav className="shop-pagination" aria-label="Pagination">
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
        </>
      ) : packages.length === 0 ? (
        <div className="account-empty">
          <span aria-hidden>📦</span>
          <p>{t("noPackages")}</p>
        </div>
      ) : (
        <>
          <article className="store-card store-card--package store-card--custom">
            <span className="store-card__kind">{t("enrollCustomPackage")}</span>
            <h3>{t("enrollCustomPackage")}</h3>
            <p className="store-card__desc">{t("enrollCustomPackageSub")}</p>
            <Link
              href={
                getStoredUser()
                  ? "/account/subscription/enroll"
                  : "/login?next=/account/subscription/enroll"
              }
              className="landing-btn landing-btn--orange store-card__btn"
            >
              {getStoredUser() ? t("joinMembership") : t("joinLogin")}
            </Link>
          </article>
          <div className="store-grid store-grid--packages">
          {packages.map((pkg) => {
            const pct = Number(pkg.discountPercent ?? 0);
            const pricing = computePackagePricing(pkg.price, pct);
            const buyHref = `/grocery/packages/${pkg.id}/buy`;
            const enrollHref = `/account/subscription/enroll?packageId=${pkg.id}`;
            const user = getStoredUser();
            const shareText = `${t("sharePackageLead")} ${pkg.name}${
              pct > 0 ? ` (-${pct}%) · ${formatMoney(pricing.total)}` : ` · ${formatMoney(pkg.price)}`
            }\n${appOrigin()}/grocery/packages`;
            return (
              <article key={pkg.id} className="store-card store-card--package">
                {pct > 0 ? (
                  <span
                    className="store-card__badge store-card__deal-badge"
                    data-testid={`package-discount-${pkg.id}`}
                  >
                    -{pct}%
                  </span>
                ) : null}
                <span className="store-card__kind">{PACKAGE_KIND_LABELS[pkg.kind] ?? pkg.kind}</span>
                {pkg.promoLabel ? (
                  <span className="store-card__promo-badge" data-testid={`package-promo-${pkg.id}`}>
                    🏷️ {pkg.promoLabel}
                  </span>
                ) : null}
                <h3>{pkg.name}</h3>
                {pkg.description ? <p className="store-card__desc">{pkg.description}</p> : null}
                <ul className="store-card__perks">
                  <li>
                    {packageItemCount(pkg.items)} {t("itemsInPackage")}
                  </li>
                  {pct > 0 ? (
                    <li>
                      {t("discount")} {pct}%
                    </li>
                  ) : null}
                  {pkg.deliveriesPerMonth > 1 ? (
                    <li>
                      {pkg.deliveriesPerMonth} {t("deliveriesPerMonth")}
                    </li>
                  ) : null}
                </ul>
                {pct > 0 ? (
                  <div className="store-card__deal" data-testid={`package-pricing-${pkg.id}`}>
                    <span className="store-card__price-original">{formatMoney(pricing.subtotal)}</span>
                    <span className="store-card__price store-card__price--sale">
                      {formatMoney(pricing.total)}
                    </span>
                    <span className="store-card__save-badge">
                      {t("packageYouSave")} {formatMoney(pricing.discountAmount)}
                    </span>
                  </div>
                ) : (
                  <p className="store-card__price">{formatMoney(pkg.price)}</p>
                )}
                <div className="store-card__actions">
                  <Link
                    href={user ? buyHref : `/login?next=${encodeURIComponent(buyHref)}`}
                    className="landing-btn landing-btn--orange store-card__btn"
                    data-testid={`buy-package-${pkg.id}`}
                  >
                    {t("buyPackageOnce")}
                  </Link>
                  <Link
                    href={user ? enrollHref : `/login?next=${encodeURIComponent(enrollHref)}`}
                    className="landing-btn landing-btn--navy store-card__btn"
                    data-testid={`subscribe-package-${pkg.id}`}
                  >
                    {user ? t("joinMembership") : t("joinLogin")}
                  </Link>
                  <WhatsAppShareLink
                    message={shareText}
                    className="landing-btn landing-btn--ghost store-card__btn"
                    testId={`share-package-${pkg.id}`}
                  >
                    🔗 {t("shareButton")}
                  </WhatsAppShareLink>
                </div>
              </article>
            );
          })}
          </div>
        </>
      )}
    </div>
  );
}
