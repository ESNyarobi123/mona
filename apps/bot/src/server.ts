import { timingSafeEqual } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import QRCode from "qrcode";
import { sendText, requestPairCode } from "./connection/whatsapp";
import { getBotState } from "./connection/bot-state";
import { patchSession } from "./services/session.service";

/**
 * Shared-secret guard for endpoints that trigger WhatsApp sends or mutate sessions.
 * Mirrors the web side (lib/auth.ts isBotChannel): fails closed when BOT_SHARED_SECRET
 * is not configured on the bot.
 */
function requireSharedSecret(req: Request, res: Response, next: NextFunction): void {
  const expected = process.env.BOT_SHARED_SECRET ?? "";
  if (!expected) {
    res.status(503).json({ success: false, error: "BOT_SHARED_SECRET haijasanidiwa kwenye bot" });
    return;
  }
  const provided =
    req.get("x-bot-shared-secret") ?? req.get("x-monana-bot-secret") ?? "";
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  const ok = a.length === b.length && timingSafeEqual(a, b);
  if (!ok) {
    res.status(401).json({ success: false, error: "Huna ruhusa (secret inahitajika)" });
    return;
  }
  next();
}

export function startHttpServer(port = Number(process.env.BOT_PORT ?? 4000)) {
  const app = express();
  app.use(express.json());

  app.get("/health", (_req, res) => res.json({ ok: true }));

  app.get("/status", (_req, res) => {
    res.json({ success: true, data: getBotState() });
  });

  app.get("/qr", async (_req, res) => {
    const data = getBotState();
    if (!data.qr) {
      return res.json({
        success: true,
        data: { qr: null, dataUrl: null, message: data.connected ? "Imeshatenganishwa" : "Hakuna QR kwa sasa" },
      });
    }
    try {
      const dataUrl = await QRCode.toDataURL(data.qr, { width: 280, margin: 2 });
      res.json({ success: true, data: { qr: data.qr, dataUrl } });
    } catch (err) {
      const message = err instanceof Error ? err.message : "QR imeshindwa";
      res.status(500).json({ success: false, error: message });
    }
  });

  /**
   * Phone-number pairing (mbadala wa QR): admin anaweka namba ya WhatsApp,
   * bot inampa code ya herufi 8 anayoiweka kwenye simu — bila camera race.
   */
  app.post("/pair", requireSharedSecret, async (req: Request, res: Response) => {
    const { phone } = req.body ?? {};
    if (!phone) {
      return res.status(400).json({ success: false, error: "phone inahitajika" });
    }
    try {
      const code = await requestPairCode(String(phone));
      res.json({ success: true, data: { code } });
    } catch (err) {
      const message = err instanceof Error ? err.message : "imeshindikana";
      res.status(503).json({ success: false, error: message });
    }
  });

  app.post("/send", requireSharedSecret, async (req: Request, res: Response) => {
    const { phone, text } = req.body ?? {};
    if (!phone || !text) {
      return res.status(400).json({ success: false, error: "phone na text vinahitajika" });
    }
    try {
      await sendText(phone, text);
      res.json({ success: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : "imeshindikana";
      res.status(503).json({ success: false, error: message });
    }
  });

  /** Prime session so member can reply with menu item numbers after slot-open reminder. */
  app.post("/membership-reminder", requireSharedSecret, async (req: Request, res: Response) => {
    const { phone, text, userId, mealSlot, menuItems } = req.body ?? {};
    if (!phone || !text || !mealSlot || !Array.isArray(menuItems)) {
      return res.status(400).json({ success: false, error: "phone, text, mealSlot, menuItems vinahitajika" });
    }
    try {
      patchSession(phone, "CHOOSING", {
        module: "RESTAURANT",
        mealSlot,
        menuItems,
        cart: [],
        userId,
        membershipMode: false,
      });
      await sendText(phone, text);
      res.json({ success: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : "imeshindikana";
      res.status(503).json({ success: false, error: message });
    }
  });

  app.listen(port, () => console.log(`[bot] HTTP bridge http://localhost:${port}`));
}
