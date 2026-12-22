import type { WAMessage } from "baileys";

/**
 * Resolve real MSISDN from a Baileys message (handles @lid vs @s.whatsapp.net).
 * `resolveLid` is an optional LID→phone resolver (the lid-registry), consulted
 * when the message arrived under an @lid JID without senderPn metadata.
 */
export function extractPhoneFromMessage(
  m: WAMessage,
  resolveLid?: (lidJid: string) => string | null
): string | null {
  const key = m.key;
  const remoteJid = key.remoteJid ?? "";
  const pn = key.senderPn ?? key.participantPn;
  if (pn?.endsWith("@s.whatsapp.net")) {
    return normalizeDigits(pn.split("@")[0]);
  }
  if (remoteJid.endsWith("@s.whatsapp.net")) {
    return normalizeDigits(remoteJid.split("@")[0]);
  }
  // LID JID: consult the registry; null when the mapping is still unknown
  // (caller decides whether to start the onboarding flow).
  if (remoteJid.endsWith("@lid")) {
    if (resolveLid) {
      const viaRegistry = resolveLid(remoteJid);
      if (viaRegistry) return viaRegistry;
    }
    console.warn("[bot] message from LID without a known mapping:", remoteJid);
    return null;
  }
  return normalizeDigits(remoteJid.split("@")[0]);
}

/**
 * Normalize a user-provided phone number (e.g. typed into chat during the LID
 * onboarding flow). Returns null when the text is not a plausible phone number.
 */
export function parseProvidedPhone(text: string): string | null {
  const digits = text.replace(/\D/g, "");
  if (digits.length < 9 || digits.length > 15) return null;
  return normalizeDigits(digits);
}

function normalizeDigits(raw: string): string {
  let d = raw.replace(/\D/g, "");
  if (d.startsWith("0") && d.length >= 10) d = `255${d.slice(1)}`;
  if (!d.startsWith("255") && d.length === 9) d = `255${d}`;
  return d;
}
