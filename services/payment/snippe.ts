/**
 * Snippe payment gateway client (Tanzania mobile money).
 * Docs: https://docs.snippe.sh/docs/2026-01-25
 *
 * Mobile money flow: create a payment with the customer's phone number →
 * the customer receives a USSD push, authorises with their PIN → Snippe sends
 * a `payment.completed` webhook. Payment status can always be re-read with
 * GET /v1/payments/{reference}.
 */
import { normalizeTanzaniaPhone } from "@monana/utils";

export const SNIPPE_DEFAULT_BASE_URL = "https://api.snippe.sh";
export const SNIPPE_API_VERSION = "2026-01-25";

export type SnippePaymentStatus =
  | "pending"
  | "completed"
  | "failed"
  | "voided"
  | "expired"
  | string;

export type SnippePayment = {
  reference: string;
  status: SnippePaymentStatus;
  amount?: number;
  currency?: string;
  expiresAt?: string | null;
  completedAt?: string | null;
  raw: unknown;
};

export type SnippeWebhookEvent = {
  /** Event id (evt_…) — use for deduplication */
  id?: string;
  /** payment.completed | payment.failed | payment.voided | payment.expired */
  type: string;
  reference: string;
  status: SnippePaymentStatus;
  amount?: number;
  currency?: string;
  failureReason?: string;
  metadata?: Record<string, unknown>;
  raw: unknown;
};

export function isSnippeConfigured(apiKey: string | null | undefined): boolean {
  return Boolean(apiKey?.trim());
}

function baseUrl(input?: string | null): string {
  return (
    input?.trim() ||
    process.env.SNIPPE_BASE_URL?.trim() ||
    SNIPPE_DEFAULT_BASE_URL
  ).replace(/\/$/, "");
}

/** Snippe accepts phone numbers in 255XXXXXXXXX form. */
export function snippePhone(phone: string): string {
  return normalizeTanzaniaPhone(phone);
}

function randomHex(bytes: number): string {
  const arr = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Idempotency keys are limited to 30 characters. */
export function snippeIdempotencyKey(seed?: string): string {
  const rand = randomHex(6); // 12 chars
  if (seed?.trim()) {
    const compact = seed.trim().replace(/[^a-zA-Z0-9-_]/g, "").slice(0, 16);
    return `mn-${compact}-${rand}`.slice(0, 30);
  }
  return `mn-${Date.now().toString(36)}-${rand}`.slice(0, 30);
}

function splitName(name: string | null | undefined): { firstname: string; lastname: string } {
  const cleaned = (name ?? "").trim().replace(/\s+/g, " ");
  if (!cleaned) return { firstname: "Monana", lastname: "Customer" };
  const [firstname, ...rest] = cleaned.split(" ");
  return { firstname, lastname: rest.join(" ") || "Monana" };
}

function customerEmail(phone: string, email?: string | null): string {
  if (email?.trim()) return email.trim();
  return `${phone}@monanafood.co.tz`;
}

type SnippeEnvelope<T> = {
  status?: string;
  code?: number;
  data?: T;
  error_code?: string;
  message?: string;
};

function parsePayment(data: unknown): SnippePayment | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  const reference = typeof d.reference === "string" ? d.reference : "";
  if (!reference) return null;
  const amountObj =
    d.amount && typeof d.amount === "object"
      ? (d.amount as { value?: number; currency?: string })
      : undefined;
  const details =
    d.details && typeof d.details === "object"
      ? (d.details as { amount?: number; currency?: string })
      : undefined;
  return {
    reference,
    status: typeof d.status === "string" ? d.status : "pending",
    amount: amountObj?.value ?? details?.amount,
    currency: amountObj?.currency ?? details?.currency,
    expiresAt: typeof d.expires_at === "string" ? d.expires_at : null,
    completedAt: typeof d.completed_at === "string" ? d.completed_at : null,
    raw: data,
  };
}

async function snippeRequest<T>(
  apiKey: string,
  path: string,
  init: RequestInit & { idempotencyKey?: string } = {},
  url?: string | null
): Promise<T> {
  const { idempotencyKey, headers, ...rest } = init;
  const res = await fetch(`${baseUrl(url)}${path}`, {
    ...rest,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      ...(headers as Record<string, string> | undefined),
    },
    cache: "no-store",
  });

  const json = (await res.json().catch(() => ({}))) as SnippeEnvelope<T>;
  if (!res.ok || json.status === "error") {
    throw new Error(
      json.message ?? `Snippe request failed (${res.status} ${json.error_code ?? ""})`.trim()
    );
  }
  if (json.data === undefined) {
    throw new Error("Snippe: jibu lisilo na data");
  }
  return json.data;
}

/**
 * Create a mobile money payment and trigger the USSD push.
 * Amount must be an integer in TZS (minimum 500).
 */
export async function createSnippeMobilePayment(params: {
  apiKey: string;
  baseUrl?: string | null;
  amount: number;
  phone: string;
  customerName?: string | null;
  customerEmail?: string | null;
  webhookUrl?: string | null;
  metadata?: Record<string, string>;
  idempotencyKey?: string;
}): Promise<SnippePayment> {
  const phone = snippePhone(params.phone);
  const amount = Math.round(params.amount);
  if (!Number.isFinite(amount) || amount < 500) {
    throw new Error("Kiasi cha malipo lazima kiwe TZS 500 au zaidi");
  }
  const { firstname, lastname } = splitName(params.customerName);

  const data = await snippeRequest<unknown>(
    params.apiKey,
    "/v1/payments",
    {
      method: "POST",
      idempotencyKey: params.idempotencyKey ?? snippeIdempotencyKey(),
      body: JSON.stringify({
        payment_type: "mobile",
        details: { amount, currency: "TZS" },
        phone_number: phone,
        customer: {
          firstname,
          lastname,
          email: customerEmail(phone, params.customerEmail),
        },
        ...(params.webhookUrl ? { webhook_url: params.webhookUrl } : {}),
        ...(params.metadata ? { metadata: params.metadata } : {}),
      }),
    },
    params.baseUrl
  );

  const payment = parsePayment(data);
  if (!payment) throw new Error("Snippe: jibu la malipo halijaeleweka");
  return payment;
}

/**
 * Re-trigger the USSD push for an existing pending payment.
 * Snippe: POST /v1/payments/{reference}/push
 */
export async function pushSnippePayment(params: {
  apiKey: string;
  baseUrl?: string | null;
  reference: string;
}): Promise<boolean> {
  const res = await fetch(
    `${baseUrl(params.baseUrl)}/v1/payments/${encodeURIComponent(params.reference)}/push`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${params.apiKey}`,
      },
      cache: "no-store",
    }
  );
  if (!res.ok) {
    const json = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(json.message ?? `Snippe push failed (${res.status})`);
  }
  return true;
}

/** Fetch a payment by its Snippe reference (UUID). */
export async function getSnippePayment(params: {
  apiKey: string;
  baseUrl?: string | null;
  reference: string;
}): Promise<SnippePayment | null> {
  const data = await snippeRequest<unknown>(
    params.apiKey,
    `/v1/payments/${encodeURIComponent(params.reference)}`,
    { method: "GET" },
    params.baseUrl
  );
  return parsePayment(data);
}

/** Map a Snippe status to the local PaymentStatus vocabulary. */
export function mapSnippeStatus(status: SnippePaymentStatus): "PENDING" | "PAID" | "FAILED" {
  switch (status) {
    case "completed":
      return "PAID";
    case "failed":
    case "voided":
    case "expired":
      return "FAILED";
    default:
      return "PENDING";
  }
}

/**
 * Verify the X-Webhook-Signature header:
 * hex(HMAC-SHA256(secret, `${timestamp}.${rawBody}`)).
 * Rejects signatures on timestamps older than 5 minutes.
 */
export async function verifySnippeWebhookSignature(params: {
  rawBody: string;
  signature: string | null | undefined;
  timestamp: string | null | undefined;
  secret: string | null | undefined;
  toleranceSeconds?: number;
}): Promise<boolean> {
  const secret = params.secret?.trim();
  const signature = params.signature?.trim().toLowerCase();
  const timestamp = params.timestamp?.trim();
  if (!secret || !signature || !timestamp) return false;

  const ts = Number(timestamp);
  const tolerance = params.toleranceSeconds ?? 300;
  if (!Number.isFinite(ts)) return false;
  // Accept both seconds and milliseconds timestamps.
  const tsMs = ts > 1e12 ? ts : ts * 1000;
  if (Math.abs(Date.now() - tsMs) > tolerance * 1000) return false;

  const encoder = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const digest = new Uint8Array(
    await globalThis.crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}.${params.rawBody}`))
  );
  const expected = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");

  // Constant-time comparison.
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) {
    diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  }
  return diff === 0;
}

/** Parse a Snippe webhook payload (API version 2026-01-25 + legacy 2026-01-01). */
export function parseSnippeWebhookEvent(raw: unknown): SnippeWebhookEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const body = raw as Record<string, unknown>;

  // Legacy flat payload: { event, reference, status, … }
  const legacyType = typeof body.event === "string" ? body.event : null;
  const envelopeType = typeof body.type === "string" ? body.type : null;
  const type = envelopeType ?? legacyType;
  if (!type) return null;

  const data =
    body.data && typeof body.data === "object"
      ? (body.data as Record<string, unknown>)
      : body;

  const reference =
    typeof data.reference === "string"
      ? data.reference
      : typeof data.payment_reference === "string"
        ? data.payment_reference
        : "";
  if (!reference) return null;

  const amountObj =
    data.amount && typeof data.amount === "object"
      ? (data.amount as { value?: number; currency?: string })
      : undefined;

  const statusFromEvent = type.startsWith("payment.") ? type.slice("payment.".length) : undefined;

  const metadata =
    data.metadata && typeof data.metadata === "object"
      ? (data.metadata as Record<string, unknown>)
      : undefined;

  return {
    id: typeof body.id === "string" ? body.id : undefined,
    type,
    reference,
    status:
      typeof data.status === "string"
        ? data.status
        : statusFromEvent ?? "pending",
    amount:
      amountObj?.value ?? (typeof data.amount === "number" ? data.amount : undefined),
    currency: amountObj?.currency ?? (typeof data.currency === "string" ? data.currency : undefined),
    failureReason:
      typeof data.failure_reason === "string"
        ? data.failure_reason
        : typeof data.reason === "string"
          ? data.reason
          : undefined,
    metadata,
    raw,
  };
}
