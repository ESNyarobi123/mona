import { z } from "zod";
import { prisma } from "@monana/db";
import { normalizeTanzaniaPhone } from "@monana/utils";
import { handle, ok, parseBody } from "../../../../lib/api";
import { ApiError, isBotChannel } from "../../../../lib/auth";

// Trusted WhatsApp bot bridge — same rule as other bot-channel endpoints.
function requireBotChannel(req: Request): void {
  if (!isBotChannel(req)) {
    throw new ApiError("Huna ruhusa (bot pekee)", 403);
  }
}

const upsertSchema = z.object({
  phone: z.string().min(6),
  state: z.string().min(1).max(64),
  data: z.unknown().optional(),
});

// GET /api/bot/sessions — bot restores its session cache after a restart.
export function GET(req: Request) {
  return handle(async () => {
    requireBotChannel(req);
    const rows = await prisma.botSession.findMany({
      orderBy: { updatedAt: "desc" },
      take: 1000,
      select: { phone: true, state: true, data: true },
    });
    return ok(rows);
  });
}

// POST /api/bot/sessions — upsert on every session mutation (hot cache lives in the bot).
export async function POST(req: Request) {
  return handle(async () => {
    requireBotChannel(req);
    const body = await parseBody(req, upsertSchema);
    const phone = normalizeTanzaniaPhone(body.phone);
    if (!/^\d{9,15}$/.test(phone)) {
      throw new ApiError("Namba ya simu si sahihi", 400);
    }
    // JSON.stringify drops `undefined` fields, which the Prisma Json column rejects.
    const data = body.data === undefined ? undefined : JSON.parse(JSON.stringify(body.data));
    await prisma.botSession.upsert({
      where: { phone },
      create: { phone, state: body.state, data },
      update: { state: body.state, data },
    });
    return ok({ saved: true });
  });
}

// DELETE /api/bot/sessions?phone=… — flow finished/cancelled.
export async function DELETE(req: Request) {
  return handle(async () => {
    requireBotChannel(req);
    const phone = normalizeTanzaniaPhone(new URL(req.url).searchParams.get("phone") ?? "");
    if (!phone) {
      throw new ApiError("phone inahitajika", 400);
    }
    await prisma.botSession.deleteMany({ where: { phone } });
    return ok({ deleted: true });
  });
}
