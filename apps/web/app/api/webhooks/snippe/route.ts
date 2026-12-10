import { getPlatformSettings } from "@monana/settings";
import { parseSnippeWebhookEvent, verifySnippeWebhookSignature } from "@monana/payment";
import { processSnippeReference } from "../../../../lib/snippe-process";

export const dynamic = "force-dynamic";

/**
 * POST /api/webhooks/snippe
 * Snippe → Monana payment events (payment.completed / failed / voided / expired).
 * Signature: X-Webhook-Signature = hex(HMAC-SHA256(secret, `${timestamp}.${rawBody}`))
 */
export async function POST(req: Request) {
  // Raw body is required for HMAC verification — do not re-serialize.
  const raw = await req.text();

  const settings = await getPlatformSettings();
  const secret = settings.snippeWebhookSecret;
  if (!secret) {
    console.error("[snippe webhook] webhook secret not configured");
    return Response.json({ ok: false, error: "webhook secret not configured" }, { status: 503 });
  }

  const valid = await verifySnippeWebhookSignature({
    rawBody: raw,
    signature: req.headers.get("x-webhook-signature"),
    timestamp: req.headers.get("x-webhook-timestamp"),
    secret,
  });
  if (!valid) {
    return Response.json({ ok: false, error: "invalid signature" }, { status: 401 });
  }

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return Response.json({ ok: false, error: "invalid json" }, { status: 400 });
  }

  const event = parseSnippeWebhookEvent(json);
  if (!event) {
    // Unknown shape — acknowledge so Snippe does not retry forever.
    return Response.json({ ok: true, ignored: true });
  }

  try {
    const result = await processSnippeReference({
      reference: event.reference,
      status: event.status,
      failureReason: event.failureReason ?? null,
      metadata: event.metadata ?? null,
    });
    return Response.json({ ok: true, status: result?.status ?? "IGNORED" });
  } catch (err) {
    // 5xx → Snippe retries with exponential backoff.
    console.error("[snippe webhook] processing failed:", err);
    return Response.json({ ok: false, error: "processing failed" }, { status: 500 });
  }
}
