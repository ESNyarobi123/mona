import { replySupportMessageSchema } from "@monana/types";
import { prisma } from "@monana/db";
import { handle, ok, parseBody } from "../../../../../../lib/api";
import { ApiError, requireAdmin } from "../../../../../../lib/auth";
import { notifyCustomerSupportReply } from "../../../../../../lib/whatsapp";

type Params = { params: Promise<{ id: string }> };

// POST /api/support/messages/:id/reply — admin stores reply + tries WhatsApp delivery
export function POST(req: Request, { params }: Params) {
  return handle(async () => {
    requireAdmin(req);
    const { id } = await params;
    const { reply } = await parseBody(req, replySupportMessageSchema);

    const existing = await prisma.supportMessage.findUnique({
      where: { id },
      include: { user: { select: { locale: true } } },
    });
    if (!existing) throw new ApiError("Ujumbe haupatikani", 404);

    const updated = await prisma.supportMessage.update({
      where: { id },
      data: {
        reply,
        status: "ANSWERED",
        repliedAt: new Date(),
      },
    });

    let whatsappDelivered = false;
    try {
      whatsappDelivered = await notifyCustomerSupportReply({
        phone: existing.phone,
        name: existing.name,
        reply,
        locale: existing.user?.locale,
      });
    } catch (err) {
      console.error(
        "[support] reply WhatsApp delivery failed:",
        err instanceof Error ? err.message : err
      );
    }

    return ok({ ...updated, whatsappDelivered });
  });
}
