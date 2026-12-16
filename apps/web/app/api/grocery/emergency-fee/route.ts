import { getPlatformSettings } from "@monana/settings";
import { handle, ok } from "../../../../lib/api";

// GET /api/grocery/emergency-fee — public: flat fee shown on the emergency order page
export function GET() {
  return handle(async () => {
    const settings = await getPlatformSettings();
    return ok({ fee: settings.emergencyDeliveryFee });
  });
}
