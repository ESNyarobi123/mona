import { startWhatsApp } from "./connection/whatsapp";
import { startHttpServer } from "./server";
import { startCronJobs } from "./cron-jobs";
import { handleMessage } from "./handlers/order.handler";
import { restorePersistedSessions } from "./services/session.service";

// Entry point for the Monana WhatsApp bot.
async function main() {
  console.log("[bot] starting Monana WhatsApp bot...");
  startHttpServer();
  startCronJobs();

  // Restore carts / in-progress payments persisted before the last restart
  // (in-memory Map is the hot cache, DB rows survive restarts).
  try {
    const restored = await restorePersistedSessions();
    if (restored > 0) console.log(`[bot] restored ${restored} session(s) from database`);
  } catch (err) {
    console.warn(
      "[bot] could not restore persisted sessions (bot continues with empty cache):",
      err instanceof Error ? err.message : err
    );
  }

  await startWhatsApp(handleMessage);
}

main().catch((err) => {
  console.error("[bot] fatal error:", err);
  process.exit(1);
});
