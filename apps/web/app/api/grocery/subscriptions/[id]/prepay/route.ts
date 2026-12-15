import {
  createSubscriptionPrepayOrder,
  getSubscriptionById,
} from "@monana/grocery";
import { handle, ok } from "../../../../../../lib/api";
import { ApiError, requireSelfAdminOrBot } from "../../../../../../lib/auth";

type Params = { params: Promise<{ id: string }> };

/** POST — customer/admin: create (or resume) the prepay order for the next cycle */
export function POST(req: Request, { params }: Params) {
  return handle(async () => {
    const { id } = await params;
    const sub = await getSubscriptionById(id);
    if (!sub) throw new ApiError("Usajili haupatikani", 404);
    requireSelfAdminOrBot(req, sub.userId);
    if (sub.status === "CANCELLED") {
      throw new ApiError("Usajili umesitishwa", 409);
    }

    const result = await createSubscriptionPrepayOrder(id);
    return ok(result, result.skipped ? 200 : 201);
  });
}
