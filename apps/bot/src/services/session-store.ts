// Best-effort persistence of bot sessions into the web DB (Prisma BotSession model).
// The in-memory Map in session.service.ts stays the hot cache; every mutation is mirrored
// here over HTTP so carts / in-progress payments survive bot restarts.
const API_BASE_URL = (process.env.API_BASE_URL ?? "http://localhost:3000/api").replace(/\/$/, "");

function botHeaders(): Record<string, string> {
  return {
    "Content-Type": "application/json",
    "x-monana-channel": "WHATSAPP",
    "x-monana-bot-secret": process.env.BOT_SHARED_SECRET ?? "",
  };
}

export type PersistedSession = {
  phone: string;
  state: string;
  data: unknown;
};

async function botFetch(
  path: string,
  init: RequestInit = {}
): Promise<{ ok: boolean; status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: { ...botHeaders(), ...init.headers },
    signal: AbortSignal.timeout(5000),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, json };
}

export async function persistBotSession(phone: string, state: string, data: unknown): Promise<void> {
  const { ok, status, json } = await botFetch("/bot/sessions", {
    method: "POST",
    body: JSON.stringify({ phone, state, data }),
  });
  if (!ok) {
    throw new Error(`persist /bot/sessions failed (${status}) ${String(json.error ?? "")}`.trim());
  }
}

export async function deleteBotSession(phone: string): Promise<void> {
  const { ok, status, json } = await botFetch(`/bot/sessions?phone=${encodeURIComponent(phone)}`, {
    method: "DELETE",
  });
  if (!ok) {
    throw new Error(`delete /bot/sessions failed (${status}) ${String(json.error ?? "")}`.trim());
  }
}

export async function fetchBotSessions(): Promise<PersistedSession[]> {
  const { ok, status, json } = await botFetch("/bot/sessions");
  if (!ok) {
    throw new Error(`fetch /bot/sessions failed (${status}) ${String(json.error ?? "")}`.trim());
  }
  const data = json.data;
  return Array.isArray(data) ? (data as PersistedSession[]) : [];
}
