const BOT_URL = process.env.BOT_URL ?? "http://localhost:4000";

export type BotStatus = {
  state: string;
  connected: boolean;
  needsQr: boolean;
  qr: string | null;
  phone: string | null;
  jid: string | null;
};

export async function fetchBotHealth(): Promise<boolean> {
  try {
    const res = await fetch(`${BOT_URL}/health`, { cache: "no-store" });
    return res.ok;
  } catch {
    return false;
  }
}

export async function fetchBotStatus(): Promise<BotStatus | null> {
  try {
    const res = await fetch(`${BOT_URL}/status`, { cache: "no-store" });
    const json = await res.json();
    if (!json.success) return null;
    return json.data as BotStatus;
  } catch {
    return null;
  }
}

export async function fetchBotQr(): Promise<{ qr: string | null; dataUrl: string | null; message?: string } | null> {
  try {
    const res = await fetch(`${BOT_URL}/qr`, { cache: "no-store" });
    const json = await res.json();
    if (!json.success) return null;
    return json.data;
  } catch {
    return null;
  }
}

export async function fetchBotPairCode(
  phone: string
): Promise<{ code: string } | null> {
  try {
    const res = await fetch(`${BOT_URL}/pair`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-bot-shared-secret": process.env.BOT_SHARED_SECRET ?? "",
      },
      body: JSON.stringify({ phone }),
      cache: "no-store",
    });
    const json = await res.json();
    if (!json.success) {
      throw new Error(json.error ?? "Bot imekataa ombi la pairing");
    }
    return json.data as { code: string };
  } catch (err) {
    if (err instanceof Error) throw err;
    return null;
  }
}
