"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { apiGet } from "../../lib/admin-api";
import { formatMoney, UNIT_LABELS } from "../../lib/format";
import { slotLabel } from "../../lib/customer-i18n";
import { useAppLocale } from "../providers/AppLocaleProvider";

type MealSlot = "BREAKFAST" | "LUNCH" | "DINNER";

type MenuItem = {
  id: string;
  name: string;
  description: string | null;
  imageUrl?: string | null;
  price: string | number;
  unit: string;
  mealSlots: MealSlot[];
};

const SLOTS: MealSlot[] = ["BREAKFAST", "LUNCH", "DINNER"];

/** Cross-window dish search — deep-links into the menu for the right meal window. */
export function RestaurantDishSearch({ compact = false }: { compact?: boolean }) {
  const { locale, t } = useAppLocale();
  const [items, setItems] = useState<MenuItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [rawQuery, setRawQuery] = useState("");
  const [query, setQuery] = useState("");

  useEffect(() => {
    const id = window.setTimeout(() => setQuery(rawQuery.trim().toLowerCase()), 180);
    return () => window.clearTimeout(id);
  }, [rawQuery]);

  useEffect(() => {
    let cancelled = false;
    async function loadAll() {
      try {
        const lists = await Promise.all(
          SLOTS.map((slot) => apiGet<MenuItem[]>(`/api/restaurant/menu?slot=${slot}`))
        );
        if (cancelled) return;
        const byId = new Map<string, MenuItem>();
        for (let i = 0; i < lists.length; i++) {
          const slot = SLOTS[i];
          for (const item of lists[i] ?? []) {
            const existing = byId.get(item.id);
            const slots = new Set<MealSlot>(
              (item.mealSlots?.length ? item.mealSlots : [slot]).filter((s): s is MealSlot =>
                SLOTS.includes(s)
              )
            );
            slots.add(slot);
            if (existing) {
              for (const s of existing.mealSlots ?? []) slots.add(s);
              byId.set(item.id, { ...existing, mealSlots: [...slots] });
            } else {
              byId.set(item.id, { ...item, mealSlots: [...slots] });
            }
          }
        }
        setItems([...byId.values()].sort((a, b) => a.name.localeCompare(b.name)));
      } catch {
        if (!cancelled) setItems([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    loadAll();
    return () => {
      cancelled = true;
    };
  }, []);

  const results = useMemo(() => {
    if (!query) return [];
    return items.filter(
      (item) =>
        item.name.toLowerCase().includes(query) ||
        (item.description ?? "").toLowerCase().includes(query)
    );
  }, [items, query]);

  return (
    <section
      className={`store-dish-search${compact ? " store-dish-search--compact" : ""}`}
      aria-label={t("menuSearchAllTitle")}
    >
      {!compact ? (
        <div className="store-dish-search__head">
          <h2>{t("menuSearchAllTitle")}</h2>
          <p>{t("menuSearchAllSub")}</p>
        </div>
      ) : null}

      <div className="store-dish-search__bar">
        <div className="shop-search">
          <svg className="shop-search__icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="2" />
            <path d="M20 20L16.5 16.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
          <input
            type="search"
            value={rawQuery}
            onChange={(e) => setRawQuery(e.target.value)}
            placeholder={t("menuSearchAcrossPlaceholder")}
            aria-label={t("menuSearchAllTitle")}
            autoComplete="off"
            data-testid="menu-search"
          />
          {rawQuery ? (
            <button
              type="button"
              className="shop-search__clear"
              onClick={() => setRawQuery("")}
              aria-label={t("menuSearchClear")}
            >
              ×
            </button>
          ) : null}
        </div>
      </div>

      {query ? (
        <div className="store-dish-search__results" data-testid="menu-search-results">
          {loading ? (
            <p className="store-dish-search__hint">{t("menuSearchLoading")}</p>
          ) : results.length === 0 ? (
            <p className="store-dish-search__hint">{t("menuSearchNoResults")}</p>
          ) : (
            <>
              <p className="store-dish-search__count">
                {t("menuSearchResultsCount").replace("{n}", String(results.length))}
              </p>
              <ul className="store-dish-search__list">
                {results.map((item) => {
                  const slots = item.mealSlots?.length ? item.mealSlots : [];
                  const primarySlot = slots[0] ?? "LUNCH";
                  const href = `/restaurant/menu?slot=${primarySlot}&q=${encodeURIComponent(rawQuery.trim())}`;
                  return (
                    <li key={item.id} className="store-dish-search__item">
                      <div className="store-dish-search__copy">
                        <Link href={href} className="store-dish-search__name">
                          {item.name}
                        </Link>
                        {item.description ? (
                          <small className="store-dish-search__desc">{item.description}</small>
                        ) : null}
                      </div>
                      <strong className="store-dish-search__price">
                        {formatMoney(item.price)}
                        <small> / {UNIT_LABELS[item.unit] ?? item.unit}</small>
                      </strong>
                      <div className="store-dish-search__slots">
                        {slots.map((slot) => (
                          <Link
                            key={slot}
                            href={`/restaurant/menu?slot=${slot}&q=${encodeURIComponent(rawQuery.trim())}`}
                            className="store-dish-search__slot"
                          >
                            {slotLabel(locale, slot)} →
                          </Link>
                        ))}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}
