-- AlterTable
ALTER TABLE "GroceryPackage" ADD COLUMN IF NOT EXISTS "promoLabel" TEXT;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "giftToName" TEXT,
ADD COLUMN IF NOT EXISTS "giftToPhone" TEXT;
