import { z } from "zod";
import { fetchBotPairCode } from "../../../../../lib/bot-client";
import { handle, ok, parseBody } from "../../../../../lib/api";
import { requireAdmin } from "../../../../../lib/auth";

// POST /api/admin/whatsapp/pair — phone-number pairing code (mbadala wa QR)
export function POST(req: Request) {
  return handle(async () => {
    requireAdmin(req);
    const { phone } = await parseBody(req, z.object({ phone: z.string().min(9).max(20) }));
    const data = await fetchBotPairCode(phone);
    if (!data) {
      return ok({ code: null, message: "Bot haipatikani — hakikisha container ya bot inaendelea" });
    }
    return ok(data);
  });
}
