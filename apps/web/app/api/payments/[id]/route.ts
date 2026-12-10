import { getPayment } from "@monana/payment";
import { processSnippeReference } from "../../../../lib/snippe-process";
import { handle, ok } from "../../../../lib/api";
import { ApiError, requireSelfAdminOrBot } from "../../../../lib/auth";

type Params = { params: Promise<{ id: string }> };

// GET /api/payments/:id — mteja (mwenyewe) au admin
export function GET(req: Request, { params }: Params) {
  return handle(async () => {
    const { id } = await params;
    const payment = await getPayment(id);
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
        console.error("[payments/:id] snippe refresh failed:", err);
      }
      const fresh = await getPayment(id);
      return ok(fresh ?? payment);
    }

    return ok(payment);
  });
}
