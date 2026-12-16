import { prisma } from "@monana/db";
import { normalizeTanzaniaPhone } from "@monana/utils";

export const SETTING_KEYS = {
  ADMIN_WHATSAPP: "admin_whatsapp_number",
  /** Customer-facing bot number — auto-saved when QR is scanned */
  BOT_WHATSAPP: "bot_whatsapp_number",
  LIPA_NAMBA: "lipa_namba",
  LIPA_NAMBA_NAME: "lipa_namba_name",
  /** Snippe payment gateway — API key (Bearer) from the Snippe dashboard */
  SNIPPE_API_KEY: "snippe_api_key",
  /** Snippe webhook signing key (whsec_…) from Settings → Webhook Secret */
  SNIPPE_WEBHOOK_SECRET: "snippe_webhook_secret",
  /** Flat fee charged on emergency grocery orders (TZS) */
  EMERGENCY_DELIVERY_FEE: "emergency_delivery_fee",
} as const;

/** Default emergency fee when no setting/env provides one. */
export const DEFAULT_EMERGENCY_DELIVERY_FEE = 5000;

export type PaymentProvider = "SNIPPE" | "MANUAL";

export type PlatformSettings = {
  adminWhatsappNumber: string;
  botWhatsappNumber: string;
  lipaNamba: string;
  lipaNambaName: string;
  snippeApiKey: string;
  snippeWebhookSecret: string;
  /** Active payment gateway — SNIPPE when an API key is configured */
  paymentProvider: PaymentProvider;
  /** Public webhook URL to paste into the Snippe dashboard */
  snippeWebhookUrl: string;
  botUrl: string;
  /** Flat fee charged on emergency grocery orders (TZS) */
  emergencyDeliveryFee: number;
};

async function getDbValue(key: string): Promise<string | null> {
  const row = await prisma.systemSetting.findUnique({ where: { key } });
  return row?.value ?? null;
}

function publicAppUrl(): string {
  const base =
    process.env.NEXT_PUBLIC_APP_URL?.trim() ||
    process.env.APP_URL?.trim() ||
    "https://monanafood.co.tz";
  return base.replace(/\/$/, "");
}

/** Merged: DB overrides, then .env fallback */
export async function getPlatformSettings(): Promise<PlatformSettings> {
  const [adminDb, botDb, lipaDb, lipaNameDb, snippeKeyDb, snippeSecretDb, emergencyFeeDb] =
    await Promise.all([
      getDbValue(SETTING_KEYS.ADMIN_WHATSAPP),
      getDbValue(SETTING_KEYS.BOT_WHATSAPP),
      getDbValue(SETTING_KEYS.LIPA_NAMBA),
      getDbValue(SETTING_KEYS.LIPA_NAMBA_NAME),
      getDbValue(SETTING_KEYS.SNIPPE_API_KEY),
      getDbValue(SETTING_KEYS.SNIPPE_WEBHOOK_SECRET),
      getDbValue(SETTING_KEYS.EMERGENCY_DELIVERY_FEE),
    ]);

  const snippeApiKey = (snippeKeyDb ?? process.env.SNIPPE_API_KEY ?? "").trim();
  const snippeWebhookSecret = (
    snippeSecretDb ??
    process.env.SNIPPE_WEBHOOK_SECRET ?? ""
  ).trim();

  const emergencyFeeRaw = (emergencyFeeDb ?? process.env.EMERGENCY_DELIVERY_FEE ?? "").trim();
  const emergencyFeeParsed = Number(emergencyFeeRaw);
  const emergencyDeliveryFee =
    emergencyFeeRaw && Number.isFinite(emergencyFeeParsed) && emergencyFeeParsed >= 0
      ? emergencyFeeParsed
      : DEFAULT_EMERGENCY_DELIVERY_FEE;

  return {
    adminWhatsappNumber:
      adminDb ?? process.env.ADMIN_WHATSAPP_NUMBER ?? "",
    botWhatsappNumber:
      botDb ?? process.env.NEXT_PUBLIC_WHATSAPP_NUMBER ?? "",
    lipaNamba: lipaDb ?? process.env.LIPA_NAMBA ?? "",
    lipaNambaName: lipaNameDb ?? process.env.LIPA_NAMBA_NAME ?? "LOCKWOOD",
    snippeApiKey,
    snippeWebhookSecret,
    paymentProvider: snippeApiKey ? "SNIPPE" : "MANUAL",
    snippeWebhookUrl: `${publicAppUrl()}/api/webhooks/snippe`,
    botUrl: process.env.BOT_URL ?? "http://localhost:4000",
    emergencyDeliveryFee,
  };
}

/** Persist linked bot number so customer links work even when bot restarts. */
export async function syncBotWhatsappNumber(phone: string | null | undefined): Promise<void> {
  const normalized = phone?.trim() ? normalizeTanzaniaPhone(phone) : "";
  if (!normalized || normalized.length < 12) return;

  const current = await getDbValue(SETTING_KEYS.BOT_WHATSAPP);
  if (current === normalized) return;

  await prisma.systemSetting.upsert({
    where: { key: SETTING_KEYS.BOT_WHATSAPP },
    create: { key: SETTING_KEYS.BOT_WHATSAPP, value: normalized },
    update: { value: normalized },
  });
}

export async function getAdminWhatsappNumber(): Promise<string | null> {
  const s = await getPlatformSettings();
  const phone = s.adminWhatsappNumber?.trim();
  if (!isUsableWhatsappNumber(phone)) return null;
  return normalizeTanzaniaPhone(phone);
}

/** A number the alerts can actually use: present, not a placeholder, normalizable MSISDN. */
export function isUsableWhatsappNumber(phone: string | null | undefined): boolean {
  const trimmed = phone?.trim() ?? "";
  if (!trimmed || trimmed.includes("XXXX")) return false;
  return normalizeTanzaniaPhone(trimmed).length >= 12;
}

/** Where the admin number comes from — surfaced to the admin UI as a warning. */
export async function getAdminWhatsappStatus(): Promise<{
  configured: boolean;
  source: "db" | "env" | "none";
}> {
  const dbValue = await getDbValue(SETTING_KEYS.ADMIN_WHATSAPP);
  if (isUsableWhatsappNumber(dbValue)) return { configured: true, source: "db" };
  const envValue = process.env.ADMIN_WHATSAPP_NUMBER?.trim() ?? "";
  if (isUsableWhatsappNumber(envValue)) return { configured: true, source: "env" };
  return { configured: false, source: "none" };
}

/**
 * Env ADMIN_WHATSAPP_NUMBER → SystemSetting on first use, so the number becomes
 * visible and editable at /admin/whatsapp (DB value wins once it exists).
 */
export async function syncAdminWhatsappNumber(): Promise<void> {
  const current = await getDbValue(SETTING_KEYS.ADMIN_WHATSAPP);
  if (isUsableWhatsappNumber(current)) return;
  const envValue = process.env.ADMIN_WHATSAPP_NUMBER?.trim() ?? "";
  if (!isUsableWhatsappNumber(envValue)) return;
  const normalized = normalizeTanzaniaPhone(envValue);
  await prisma.systemSetting.upsert({
    where: { key: SETTING_KEYS.ADMIN_WHATSAPP },
    create: { key: SETTING_KEYS.ADMIN_WHATSAPP, value: normalized },
    update: { value: normalized },
  });
  console.log("[settings] ADMIN_WHATSAPP_NUMBER (env) imenakiliwa kwenye SystemSetting");
}

export async function updatePlatformSettings(input: {
  adminWhatsappNumber?: string;
  lipaNamba?: string;
  lipaNambaName?: string;
  snippeApiKey?: string;
  snippeWebhookSecret?: string;
  emergencyDeliveryFee?: number;
}) {
  const upserts: Promise<unknown>[] = [];

  if (input.adminWhatsappNumber !== undefined) {
    upserts.push(
      prisma.systemSetting.upsert({
        where: { key: SETTING_KEYS.ADMIN_WHATSAPP },
        create: {
          key: SETTING_KEYS.ADMIN_WHATSAPP,
          value: normalizeTanzaniaPhone(input.adminWhatsappNumber),
        },
        update: { value: normalizeTanzaniaPhone(input.adminWhatsappNumber) },
      })
    );
  }
  if (input.lipaNamba !== undefined) {
    upserts.push(
      prisma.systemSetting.upsert({
        where: { key: SETTING_KEYS.LIPA_NAMBA },
        create: { key: SETTING_KEYS.LIPA_NAMBA, value: input.lipaNamba.trim() },
        update: { value: input.lipaNamba.trim() },
      })
    );
  }
  if (input.lipaNambaName !== undefined) {
    upserts.push(
      prisma.systemSetting.upsert({
        where: { key: SETTING_KEYS.LIPA_NAMBA_NAME },
        create: { key: SETTING_KEYS.LIPA_NAMBA_NAME, value: input.lipaNambaName.trim() },
        update: { value: input.lipaNambaName.trim() },
      })
    );
  }
  if (input.snippeApiKey !== undefined) {
    upserts.push(
      prisma.systemSetting.upsert({
        where: { key: SETTING_KEYS.SNIPPE_API_KEY },
        create: { key: SETTING_KEYS.SNIPPE_API_KEY, value: input.snippeApiKey.trim() },
        update: { value: input.snippeApiKey.trim() },
      })
    );
  }
  if (input.snippeWebhookSecret !== undefined) {
    upserts.push(
      prisma.systemSetting.upsert({
        where: { key: SETTING_KEYS.SNIPPE_WEBHOOK_SECRET },
        create: { key: SETTING_KEYS.SNIPPE_WEBHOOK_SECRET, value: input.snippeWebhookSecret.trim() },
        update: { value: input.snippeWebhookSecret.trim() },
      })
    );
  }
  if (input.emergencyDeliveryFee !== undefined) {
    const fee = String(Math.max(0, Math.round(input.emergencyDeliveryFee)));
    upserts.push(
      prisma.systemSetting.upsert({
        where: { key: SETTING_KEYS.EMERGENCY_DELIVERY_FEE },
        create: { key: SETTING_KEYS.EMERGENCY_DELIVERY_FEE, value: fee },
        update: { value: fee },
      })
    );
  }

  await Promise.all(upserts);
  return getPlatformSettings();
}

export {
  DEFAULT_LANDING_TICKER_SETTINGS,
  LANDING_TICKER_KEY,
  displayOrderCount,
  getLandingTickerSettings,
  updateLandingTickerSettings,
  type LandingTickerSettings,
} from "./landing";

export {
  DEFAULT_DELIVERY_PRICING,
  computeDeliveryQuote,
  getDeliveryPricingConfig,
  updateDeliveryPricingConfig,
  type DeliveryPricingConfig,
  type DeliveryPricingMode,
  type DeliveryQuote,
} from "./delivery-pricing";
