import { prisma } from "@monana/db";
import type { AppLocale } from "@monana/i18n";
import {
  computePackageLinePricing,
  getUpcomingGroceryDeliverySlots,
  parsePackageItems,
} from "@monana/utils";

/**
 * One-off package purchase payload: exact package items snapshotted at their
 * current package-discounted prices, plus delivery slots constrained by the
 * package's own orderCutoffHours.
 */
export async function getPackageOneOffCheckout(packageId: string, locale: AppLocale = "en") {
  const pkg = await prisma.groceryPackage.findUnique({ where: { id: packageId } });
  if (!pkg || !pkg.active) throw new Error("Kifurushi hakipatikani au hakiko hai");

  const packageItems = parsePackageItems(pkg.items);
  if (!packageItems.length) throw new Error("Kifurushi hakina bidhaa");

  const products = await prisma.product.findMany({
    where: { id: { in: packageItems.map((it) => it.productId) } },
  });
  const byId = new Map(products.map((p) => [p.id, p]));

  let originalSubtotal = 0;
  let discountedSubtotal = 0;
  const items = packageItems.map((it) => {
    const product = byId.get(it.productId);
    if (!product || !product.available) {
      throw new Error(`Bidhaa haipatikani kwenye kifurushi: ${it.productId}`);
    }
    const line = computePackageLinePricing(product.price, it.quantity, pkg.discountPercent);
    originalSubtotal += line.originalLineTotal;
    discountedSubtotal += line.lineTotal;
    return {
      productId: product.id,
      name: product.name,
      unit: product.unit,
      inStock: product.inStock,
      ...line,
    };
  });

  const subtotal = Math.round(originalSubtotal * 100) / 100;
  const total = Math.round(discountedSubtotal * 100) / 100;
  const pct = Number(pkg.discountPercent ?? 0);

  return {
    package: {
      id: pkg.id,
      name: pkg.name,
      description: pkg.description,
      promoLabel: pkg.promoLabel,
      kind: pkg.kind,
      price: Number(pkg.price),
      discountPercent: pct,
      freeDelivery: pkg.freeDelivery,
      orderCutoffHours: pkg.orderCutoffHours,
    },
    items,
    pricing: {
      subtotal,
      discountPercent: pct,
      discountAmount: Math.round((subtotal - total) * 100) / 100,
      total,
      itemCount: items.length,
    },
    deliverySlots: getUpcomingGroceryDeliverySlots({
      cutoffHours: pkg.orderCutoffHours,
      locale,
    }),
  };
}
