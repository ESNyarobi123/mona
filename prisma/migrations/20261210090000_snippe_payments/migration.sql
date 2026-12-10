-- AlterEnum
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'SNIPPE';

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "provider" TEXT,
ADD COLUMN IF NOT EXISTS "providerReference" TEXT,
ADD COLUMN IF NOT EXISTS "payerPhone" TEXT,
ADD COLUMN IF NOT EXISTS "paidAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "failureReason" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Payment_providerReference_key" ON "Payment"("providerReference");

-- AlterTable
ALTER TABLE "CheckoutIntent" ADD COLUMN IF NOT EXISTS "paymentProvider" TEXT,
ADD COLUMN IF NOT EXISTS "providerReference" TEXT,
ADD COLUMN IF NOT EXISTS "payerPhone" TEXT,
ADD COLUMN IF NOT EXISTS "failureReason" TEXT;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CheckoutIntent_providerReference_idx" ON "CheckoutIntent"("providerReference");
