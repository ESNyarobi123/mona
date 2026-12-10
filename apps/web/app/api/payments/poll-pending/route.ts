import { pollPendingSnippePayments } from "../../../../lib/snippe-process";
import { handle, ok } from "../../../../lib/api";
import { requireCronOrAdmin } from "../../../../lib/auth";

// POST /api/payments/poll-pending — cron safety net (webhook may be missed)
export function POST(req: Request) {
  return handle(async () => {
    requireCronOrAdmin(req);
    return ok(await pollPendingSnippePayments(20));
  });
}
