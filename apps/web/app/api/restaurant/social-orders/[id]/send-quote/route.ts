import { sendSocialOrderQuote } from "@monana/restaurant";
import { sendSocialOrderQuoteSchema } from "@monana/types";
import { handle, ok, parseBody } from "../../../../../../lib/api";
import { requireAdmin } from "../../../../../../lib/auth";
import { notifyCustomerSocialOrderQuote } from "../../../../../../lib/whatsapp";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/restaurant/social-orders/:id/send-quote — admin Send Price (RFQ)
export function POST(req: Request, ctx: Ctx) {
  return handle(async () => {
    requireAdmin(req);
    const { id } = await ctx.params;
    const input = await parseBody(req, sendSocialOrderQuoteSchema);

    let quotedPrice: number;
    let itemized: { itemsCost: number; surcharge: number; deliveryFee: number } | null = null;
    if (input.itemsCost !== undefined) {
      const itemsCost = Number(input.itemsCost);
      const surcharge = Number(input.surcharge ?? 0);
      const deliveryFee = Number(input.deliveryFee ?? 0);
      quotedPrice = itemsCost + surcharge + deliveryFee;
      itemized = { itemsCost, surcharge, deliveryFee };
    } else {
      quotedPrice = Number(input.quotedPrice);
    }

    const result = await sendSocialOrderQuote(id, quotedPrice, input.adminNote, itemized);

    const phone = result.socialOrder.user?.phone;
    if (phone) {
      void notifyCustomerSocialOrderQuote({
        phone,
        dishName: result.socialOrder.dishName,
        quotedPrice: result.quotedPrice,
        payUrl: result.payUrl,
        locale: result.socialOrder.user?.locale,
        itemsCost: result.itemsCost,
        surcharge: result.surcharge,
        deliveryFee: result.deliveryFee,
      });
    }

    return ok({
      ...result.socialOrder,
      payUrl: result.payUrl,
      payPath: result.payPath,
      priceLabel: result.priceLabel,
      itemsCost: result.itemsCost,
      surcharge: result.surcharge,
      deliveryFee: result.deliveryFee,
    });
  });
}
