import {
  cancelCateringRequest,
  getCateringRequestById,
  updateCateringRequestStatus,
} from "@monana/catering";
import { cateringRequestStatusSchema } from "@monana/types";
import { z } from "zod";
import { handle, ok, parseBody } from "../../../../../lib/api";
import { ApiError, getAuth, requireAdmin, requireAuth } from "../../../../../lib/auth";
import { notifyCustomerCateringRejected } from "../../../../../lib/whatsapp";

type Ctx = { params: Promise<{ id: string }> };

const patchSchema = z.object({
  status: cateringRequestStatusSchema,
  adminNote: z.string().trim().max(1000).nullable().optional(),
});

export function GET(req: Request, ctx: Ctx) {
  return handle(async () => {
    const { id } = await ctx.params;
    const row = await getCateringRequestById(id);
    if (!row) throw new ApiError("Ombi la catering halipatikani", 404);
    const auth = getAuth(req);
    if (!auth) throw new ApiError("Ingia kwanza", 401);
    if (auth.role !== "ADMIN" && auth.sub !== row.userId) throw new ApiError("Huna ruhusa", 403);
    return ok(row);
  });
}

export function PATCH(req: Request, ctx: Ctx) {
  return handle(async () => {
    requireAdmin(req);
    const { id } = await ctx.params;
    const input = await parseBody(req, patchSchema);
    const updated = await updateCateringRequestStatus(id, input.status, input.adminNote);

    if (updated.status === "REJECTED" && updated.adminNote && updated.user?.phone) {
      try {
        await notifyCustomerCateringRejected({
          phone: updated.user.phone,
          label:
            updated.package?.nameSw ??
            updated.package?.nameEn ??
            updated.eventType,
          reason: updated.adminNote,
          locale: updated.user.locale,
        });
      } catch (err) {
        console.error("[catering] rejection notification failed:", err);
      }
    }

    return ok(updated);
  });
}

export function DELETE(req: Request, ctx: Ctx) {
  return handle(async () => {
    const auth = requireAuth(req);
    const { id } = await ctx.params;
    let reason = "";
    const raw = (await req.json().catch(() => null)) as { reason?: unknown } | null;
    if (raw && typeof raw.reason === "string") reason = raw.reason.trim();
    if (!reason) {
      const url = new URL(req.url);
      reason = (url.searchParams.get("reason") ?? "").trim();
    }
    if (!reason) {
      throw new ApiError("Tafadhali eleza sababu ya kufuta ombi hili", 400);
    }
    return ok(await cancelCateringRequest(id, auth.sub, reason));
  });
}
