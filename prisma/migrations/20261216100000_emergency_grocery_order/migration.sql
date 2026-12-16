-- Emergency grocery order: flag + fee snapshot + admin-editable fee setting
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "isEmergency" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "emergencyFee" DECIMAL(12,2);
INSERT INTO "SystemSetting" (key, value, "updatedAt") VALUES ('emergency_delivery_fee','5000',now()) ON CONFLICT (key) DO NOTHING;
