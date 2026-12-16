/** Shared grocery-package pricing helpers (used by subscriptions, one-off purchases and UI cards). */

export type PackageItem = { productId: string; quantity: number };

export function parsePackageItems(raw: unknown): PackageItem[] {
  if (!Array.isArray(raw)) throw new Error("Mfuko hauna bidhaa sahihi");
  return raw.map((row) => {
    if (!row || typeof row !== "object") throw new Error("Mfuko hauna bidhaa sahihi");
    const { productId, quantity } = row as PackageItem;
    if (!productId || !quantity || quantity <= 0) throw new Error("Mfuko hauna bidhaa sahihi");
    return { productId, quantity };
  });
}

export function clampDiscountPercent(
  value?: { toString(): string } | number | string | null
): number {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, n));
}

/**
 * Apply a package's discountPercent to a subtotal.
 * Mirrors the subscription pricing formula: round(subtotal * pct / 100).
 */
export function computePackagePricing(
  subtotal: { toString(): string } | number | string,
  discountPercent?: { toString(): string } | number | string | null
) {
  const base = Math.max(0, Number(subtotal) || 0);
  const pct = clampDiscountPercent(discountPercent);
  const discountAmount = Math.round(base * (pct / 100));
  return {
    subtotal: base,
    discountPercent: pct,
    discountAmount,
    total: base - discountAmount,
  };
}

/** Discounted unit price (2-decimal precision — matches OrderItem.price). */
export function applyPackageDiscountToUnitPrice(
  unitPrice: { toString(): string } | number | string,
  discountPercent?: { toString(): string } | number | string | null
): number {
  const base = Math.max(0, Number(unitPrice) || 0);
  const pct = clampDiscountPercent(discountPercent);
  return Math.round(base * (100 - pct)) / 100;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Per-line snapshot for a one-off package purchase at discounted prices. */
export function computePackageLinePricing(
  originalUnitPrice: { toString(): string } | number | string,
  quantity: number,
  discountPercent?: { toString(): string } | number | string | null
) {
  const originalPrice = Math.max(0, Number(originalUnitPrice) || 0);
  const price = applyPackageDiscountToUnitPrice(originalPrice, discountPercent);
  return {
    originalPrice,
    price,
    quantity,
    originalLineTotal: round2(originalPrice * quantity),
    lineTotal: round2(price * quantity),
  };
}
