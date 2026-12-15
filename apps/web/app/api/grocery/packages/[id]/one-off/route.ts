import { getPackageOneOffCheckout } from "@monana/grocery";
import { parseLocale } from "@monana/i18n";
import { handle, ok } from "../../../../../../lib/api";
import { ApiError } from "../../../../../../lib/auth";

type Params = { params: Promise<{ id: string }> };

/** GET — one-off (no-subscription) purchase details for a package: discounted items + delivery slots. */
export function GET(req: Request, { params }: Params) {
  return handle(async () => {
    const { id } = await params;
    const url = new URL(req.url);
    const locale = parseLocale(url.searchParams.get("locale"));
    try {
      return ok(await getPackageOneOffCheckout(id, locale));
    } catch (err) {
      throw new ApiError(err instanceof Error ? err.message : "Kifurushi hakipatikani", 404);
    }
  });
}
