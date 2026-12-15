-- AlterTable: customer cancellation reason for catering requests
ALTER TABLE "CateringRequest" ADD COLUMN IF NOT EXISTS "cancellationReason" TEXT;
