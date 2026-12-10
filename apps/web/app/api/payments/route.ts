import { createPaymentSchema } from "@monana/types";
import {
  attachSnippeReferenceToIntent,
  attachSnippeReferenceToOrder,
  createPaymentRequest,
  createSnippeMobilePayment,
  listPayments,
  prepareSnippeIntentPayment,
  prepareSnippeOrderPayment,
  pushSnippePayment,
} from "@monana/payment";
import { getPlatformSettings } from "@monana/settings";
import { normalizeTanzaniaPhone } from "@monana/utils";
import type { BusinessModule } from "@monana/db";
import { getCheckoutIntent } from "@monana/orders";
import { parsePagination } from "@monana/utils";
import { prisma } from "@monana/db";
import { buildLipaPaymentInstructions } from "../../../lib/payment-instructions";
import { handle, ok, parseBody } from "../../../lib/api";
import { ApiError, getAuth, isBotChannel, requireAdmin } from "../../../lib/auth";

// GET /api/payments — admin (paginated)
export async function GET(req: Request) {
  return handle(async () => {
    requireAdmin(req);
    const url = new URL(req.url);
    const status = url.searchParams.get("status") as
      | Parameters<typeof listPayments>[0]
      | null;
    const module = url.searchParams.get("module") as BusinessModule | null;
    const pagination = parsePagination(url.searchParams);
    const q = url.searchParams.get("q") ?? undefined;
    return ok(
      await listPayments(
        status ?? undefined,
        {
          module: module ?? undefined,
          page: pagination.page,
          limit: pagination.limit,
          q,
        }
      )
    );
  });
}

function resolvePhone(input: string | null | undefined, fallback: string | null | undefined) {
  const raw = input?.trim() || fallback?.trim() || "";
  if (!raw) return "";
  const normalized = normalizeTanzaniaPhone(raw);
  return normalized.length >= 12 ? normalized : "";
}

// POST /api/payments { orderId | intentId, phone? } — Lipa Namba or Snippe USSD push
export async function POST(req: Request) {
  return handle(async () => {
    const body = await parseBody(req, createPaymentSchema);
    const locale = new URL(req.url).searchParams.get("locale");
    const auth = getAuth(req);
    if (!auth && !isBotChannel(req)) {
      throw new ApiError("Ingia kwanza", 401);
    }

    const settings = await getPlatformSettings();
    const useSnippe = settings.paymentProvider === "SNIPPE" && !!settings.snippeApiKey;

    if (body.intentId) {
      const intent = await getCheckoutIntent(body.intentId);
      if (!intent) throw new ApiError("Checkout haipatikani", 404);
      if (intent.consumedAt) throw new ApiError("Malipo tayari yamewasilishwa", 409);
      if (intent.expiresAt <= new Date()) {
        throw new ApiError("Muda wa malipo umepita. Tengeneza oda mpya.", 410);
      }
      if (auth && auth.role !== "ADMIN" && auth.sub !== intent.userId) {
        throw new ApiError("Huna ruhusa", 403);
      }

      if (useSnippe) {
        const phone = resolvePhone(body.phone, intent.user?.phone);
        if (!phone) {
          throw new ApiError("Weka namba ya simu ya kulipia (mf. 07XX XXX XXX)", 400);
        }

        await prepareSnippeIntentPayment(intent.id);
        const payment = await createSnippeMobilePayment({
          apiKey: settings.snippeApiKey,
          amount: Number(intent.total),
          phone,
          customerName: intent.user?.name,
          customerEmail: intent.user?.email,
          webhookUrl: settings.snippeWebhookUrl,
          metadata: { intentId: intent.id },
        });
        await attachSnippeReferenceToIntent(intent.id, {
          providerReference: payment.reference,
          payerPhone: phone,
        });

        return ok(
          {
            kind: "CHECKOUT_INTENT" as const,
            provider: "SNIPPE" as const,
            intentId: intent.id,
            payment: {
              id: intent.id,
              status: "PENDING",
              reference: payment.reference,
              amount: intent.total,
            },
            push: { phone },
          },
          201
        );
      }

      const { instructions, qrDataUrl } = await buildLipaPaymentInstructions(
        Number(intent.total),
        intent.paymentToken,
        locale
      );

      return ok(
        {
          kind: "CHECKOUT_INTENT" as const,
          provider: "MANUAL" as const,
          intentId: intent.id,
          payment: {
            id: intent.id,
            status: "PENDING",
            reference: intent.paymentToken,
            amount: intent.total,
          },
          instructions,
          qrDataUrl,
        },
        201
      );
    }

    const orderId = body.orderId!;
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: { payment: true, user: { select: { name: true, email: true, phone: true } } },
    });
    if (!order) throw new ApiError("Oda haipatikani", 404);

    if (auth && auth.role !== "ADMIN" && auth.sub !== order.userId) {
      throw new ApiError("Huna ruhusa", 403);
    }

    if (order.status === "CANCELLED") {
      throw new ApiError("Oda hii ilifutwa", 409);
    }

    if (
      order.paymentTiming === "PAY_ON_DELIVERY" &&
      !["ON_THE_WAY", "DELIVERED"].includes(order.status)
    ) {
      throw new ApiError("Omba kulipia baada ya kupokea mzigo wako", 409);
    }

    if (useSnippe) {
      const phone = resolvePhone(body.phone, order.user?.phone);
      if (!phone) {
        throw new ApiError("Weka namba ya simu ya kulipia (mf. 07XX XXX XXX)", 400);
      }

      const payment = await prepareSnippeOrderPayment(order.id);

      if (payment.status === "PAID") {
        return ok({
          kind: "ORDER" as const,
          provider: "SNIPPE" as const,
          payment,
          status: "PAID",
          push: { phone },
        });
      }

      // Same pending payment + same phone → just re-trigger the USSD push.
      if (payment.providerReference && payment.payerPhone === phone) {
        try {
          await pushSnippePayment({
            apiKey: settings.snippeApiKey,
            reference: payment.providerReference,
          });
          return ok(
            {
              kind: "ORDER" as const,
              provider: "SNIPPE" as const,
              payment,
              push: { phone },
            },
            201
          );
        } catch {
          // fall through and create a fresh payment
        }
      }

      const snippe = await createSnippeMobilePayment({
        apiKey: settings.snippeApiKey,
        amount: Number(payment.amount),
        phone,
        customerName: order.user?.name,
        customerEmail: order.user?.email,
        webhookUrl: settings.snippeWebhookUrl,
        metadata: { orderId: order.id },
      });
      const updated = await attachSnippeReferenceToOrder(payment.id, {
        providerReference: snippe.reference,
        payerPhone: phone,
      });

      return ok(
        {
          kind: "ORDER" as const,
          provider: "SNIPPE" as const,
          payment: updated,
          push: { phone },
        },
        201
      );
    }

    const payment = await createPaymentRequest(orderId);
    const { instructions, qrDataUrl } = await buildLipaPaymentInstructions(
      Number(payment.amount),
      payment.reference ?? "",
      locale
    );

    return ok(
      {
        kind: "ORDER" as const,
        provider: "MANUAL" as const,
        payment,
        instructions,
        qrDataUrl,
      },
      201
    );
  });
}
