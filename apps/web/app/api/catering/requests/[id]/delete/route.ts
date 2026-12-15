import { deleteCateringRequest } from "@monana/catering";
import { handle, ok } from "../../../../../../lib/api";
import { requireAdmin } from "../../../../../../lib/auth";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/catering/requests/:id/delete — admin hard-delete of a terminal request
export function POST(req: Request, ctx: Ctx) {
  return handle(async () => {
    requireAdmin(req);
    const { id } = await ctx.params;
    return ok(await deleteCateringRequest(id));
  });
}
