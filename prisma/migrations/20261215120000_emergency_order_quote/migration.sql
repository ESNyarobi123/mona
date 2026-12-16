-- AlterTable: itemized emergency/special order quote fields
ALTER TABLE "RestaurantCustomOrder"
  ADD COLUMN IF NOT EXISTS "itemsCost" DECIMAL(12,2),
  ADD COLUMN IF NOT EXISTS "surcharge" DECIMAL(12,2),
  ADD COLUMN IF NOT EXISTS "deliveryFee" DECIMAL(12,2);
