import { createSupportMessageSchema } from "@monana/types";
import { normalizeTanzaniaPhone } from "@monana/utils";
import { prisma } from "@monana/db";
import { handle, ok, parseBody } from "../../../../lib/api";
import { ApiError, getAuth, requireAdmin } from "../../../../lib/auth";
import { notifyAdminSupportMessage } from "../../../../lib/whatsapp";

const MAX_MESSAGES_PER_HOUR = 5;
const HOUR_MS = 60 * 60 * 1000;

// GET /api/support/messages?phone=  (customer lookup)
// GET /api/support/messages?scope=admin&status=OPEN  (admin inbox)
export function GET(req: Request) {
  return handle(async () => {
    const url = new URL(req.url);

    if (url.searchParams.get("scope") === "admin") {
      requireAdmin(req);
      const statusRaw = url.searchParams.get("status");
      const status =
        statusRaw === "OPEN" || statusRaw === "ANSWERED" ? statusRaw : undefined;
      const messages = await prisma.supportMessage.findMany({
        where: status ? { status } : {},
        orderBy: { createdAt: "desc" },
        take: 200,
      });
      return ok({ items: messages });
    }

    const auth = getAuth(req);
    const phoneParam = url.searchParams.get("phone")?.trim();
    const rawPhone = phoneParam || auth?.phone;
    if (!rawPhone) throw new ApiError("Weka namba ya simu", 400);
    const phone = normalizeTanzaniaPhone(rawPhone);
    if (!phone || phone.length < 9) throw new ApiError("Namba ya simu si sahihi", 422);

    const messages = await prisma.supportMessage.findMany({
      where: { phone },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true,
        name: true,
        message: true,
        reply: true,
        status: true,
        contextKind: true,
        contextId: true,
        createdAt: true,
        repliedAt: true,
      },
    });
    return ok(messages);
  });
}

// POST /api/support/messages — customer sends a message to the Monana team
export function POST(req: Request) {
  return handle(async () => {
    const input = await parseBody(req, createSupportMessageSchema);
    const auth = getAuth(req);

    let userId: string | null = null;
    let name = input.name?.trim() || "";
    let rawPhone = input.phone?.trim() || "";

    if (auth) {
      userId = auth.sub;
      const user = await prisma.user.findUnique({
        where: { id: auth.sub },
        select: { name: true, phone: true },
      });
      if (!rawPhone) rawPhone = user?.phone ?? auth.phone;
      if (!name) name = user?.name?.trim() || "";
    }

    if (!rawPhone) throw new ApiError("Namba ya simu ni lazima", 422);
    const phone = normalizeTanzaniaPhone(rawPhone);
    if (!phone || phone.length < 9) throw new ApiError("Namba ya simu si sahihi", 422);
    if (name.length < 2) throw new ApiError("Andika jina lako (angalau herufi 2)", 422);

    const since = new Date(Date.now() - HOUR_MS);
    const recentCount = await prisma.supportMessage.count({
      where: { phone, createdAt: { gte: since } },
    });
    if (recentCount >= MAX_MESSAGES_PER_HOUR) {
      throw new ApiError(
        "Umetuma ujumbe mwingi mno. Tafadhali subiri saa moja kisha ujaribu tena.",
        429
      );
    }

    const created = await prisma.supportMessage.create({
      data: {
        userId,
        phone,
        name,
        message: input.message,
        contextKind: input.contextKind || null,
        contextId: input.contextId || null,
      },
    });

    await notifyAdminSupportMessage({
      id: created.id,
      name: created.name,
      phone: created.phone,
      message: created.message,
      contextKind: created.contextKind,
    }).catch((err: unknown) => {
      console.error(
        "[support] admin alert failed:",
        err instanceof Error ? err.message : err
      );
    });

    return ok(created, 201);
  });
}
