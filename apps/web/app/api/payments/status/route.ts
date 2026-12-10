import { prisma } from "@monana/db";
import { getCheckoutIntent } from "@monana/orders";
import { getPayment } from "@monana/payment";
import { processSnippeReference } from "../../../../lib/snippe-process";
import { handle, ok } from "../../../../lib/api";
import { ApiError, requireSelfAdminOrBot } from "../../../../lib/auth";

type LocalStatus = "PENDING" | "PAID" | "FAILED";

function localStatus(status: string | null | undefined): LocalStatus {
  if (status === "PAID") return "PAID";
  if (status === "FAILED" || status === "REFUNDED") return "FAILED";
  return "PENDING";
}

/**
 * GET /api/payments/status?paymentId=… | ?intentId=…
 * Refreshes a pending Snippe payment from the gateway and returns its status.
 * Used by the payment page and the WhatsApp bot to follow the USSD push.
 */
export function GET(req: Request) {
  return handle(async () => {
    const url = new URL(req.url);
    const paymentId = url.searchParams.get("paymentId");
    const intentId = url.searchParams.get("intentId");
    if (!paymentId && !intentId) {
      throw new ApiError("paymentId au intentId inahitajika", 400);
    }

    if (paymentId) {
      const payment = await getPayment(paymentId);
      if (!payment) throw new ApiError("Malipo hayapatikani", 404);
      requireSelfAdminOrBot(req, payment.userId);

      if (
        payment.method === "SNIPPE" &&
        payment.status === "PENDING" &&
        payment.providerReference
      ) {
        try {
          await processSnippeReference({ reference: payment.providerReference });
        } catch (err) {
          console.error("[payments/status] snippe refresh failed:", err);
        }
      }

      const fresh = await getPayment(paymentId);
      return ok({
        status: localStatus(fresh?.status),
        paymentId,
        orderId: fresh?.orderId,
        reference: fresh?.providerReference ?? null,
        failureReason: fresh?.failureReason ?? null,
      });
    }

    const intent = await getCheckoutIntent(intentId!);
    if (!intent) throw new ApiError("Checkout haipatikani", 404);
    requireSelfAdminOrBot(req, intent.userId);

    if (intent.consumedAt && intent.orderId) {
      const payment = await prisma.payment.findUnique({ where: { orderId: intent.orderId } });
      return ok({
        status: localStatus(payment?.status),
        intentId: intent.id,
        orderId: intent.orderId,
      });
    }

    if (intent.providerReference) {
      let processed = null;
      try {
        processed = await processSnippeReference({ reference: intent.providerReference });
      } catch (err) {
        console.error("[payments/status] snippe refresh failed:", err);
      }
      const fresh = await prisma.checkoutIntent.findUnique({
        where: { id: intent.id },
        select: { consumedAt: true, orderId: true, failureReason: true },
      });
      if (processed?.status === "FAILED" || fresh?.failureReason) {
        return ok({
          status: "FAILED" as const,
          intentId: intent.id,
          failureReason: fresh?.failureReason ?? null,
        });
      }
      if (fresh?.orderId) {
        const payment = await prisma.payment.findUnique({ where: { orderId: fresh.orderId } });
        return ok({
          status: localStatus(payment?.status),
          intentId: intent.id,
          orderId: fresh.orderId,
        });
      }
      return ok({
        status: "PENDING" as const,
        intentId: intent.id,
        failureReason: fresh?.failureReason ?? null,
      });
    }

    return ok({ status: "PENDING" as const, intentId: intent.id, orderId: null });
  });
}
