import { getPlatformSettings } from "@monana/settings";
import { handle, ok } from "../../../../lib/api";
import { ApiError, getAuth, isBotChannel } from "../../../../lib/auth";

// GET /api/payments/provider — which gateway is active (SNIPPE or manual Lipa Namba)
export function GET(req: Request) {
  return handle(async () => {
    const auth = getAuth(req);
    if (!auth && !isBotChannel(req)) {
      throw new ApiError("Ingia kwanza", 401);
    }
    const settings = await getPlatformSettings();
    return ok({
      provider: settings.paymentProvider,
      minAmount: 500,
      currency: "TZS",
      ...(auth?.role === "ADMIN" ? { webhookUrl: settings.snippeWebhookUrl } : {}),
    });
  });
}
