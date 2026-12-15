import { platformSettingsSchema } from "@monana/types";
import {
  getAdminWhatsappStatus,
  getPlatformSettings,
  syncBotWhatsappNumber,
  updatePlatformSettings,
} from "@monana/settings";
import { fetchBotHealth, fetchBotStatus } from "../../../../lib/bot-client";
import { handle, ok, parseBody } from "../../../../lib/api";
import { requireAdmin } from "../../../../lib/auth";

// GET /api/admin/settings — platform settings + bot status + config warnings
export function GET(req: Request) {
  return handle(async () => {
    requireAdmin(req);
    const settings = await getPlatformSettings();
    const botOnline = await fetchBotHealth();
    const botStatus = botOnline ? await fetchBotStatus() : null;
    if (botStatus?.connected && botStatus.phone) {
      void syncBotWhatsappNumber(botStatus.phone);
    }
    const adminWhatsapp = await getAdminWhatsappStatus();
    return ok({
      settings,
      bot: { online: botOnline, status: botStatus },
      warnings: {
        adminWhatsappMissing: !adminWhatsapp.configured,
        adminWhatsappSource: adminWhatsapp.source,
      },
    });
  });
}

// PATCH /api/admin/settings — admin number, Lipa Namba
export function PATCH(req: Request) {
  return handle(async () => {
    requireAdmin(req);
    const input = await parseBody(req, platformSettingsSchema);
    const settings = await updatePlatformSettings(input);
    return ok(settings);
  });
}
