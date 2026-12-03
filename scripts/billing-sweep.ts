/**
 * KID-2544: manual billing trigger with a dry-run mode.
 *
 * The monthly routine and operators can run the same sweep the bootstrap pass
 * runs, with real cycle peaks and amounts, without persisting anything:
 *
 *   npx tsx scripts/billing-sweep.ts --dry-run
 *   npx tsx scripts/billing-sweep.ts --json '{"dryRun": true}'
 *   npx tsx scripts/billing-sweep.ts            # real run (inserts + emails)
 *
 * A dry run writes no daycare_invoice row, sends no owner email, and skips
 * overdue enforcement. The JSON on stdout is the run report: every invoice
 * that would be generated (daycare, branch, plan, cycle, peak, amounts) plus
 * the count of pending invoices that would cross into overdue.
 */
async function main() {
  const args = process.argv.slice(2);
  let dryRun = args.includes("--dry-run") || args.includes("--dryRun");
  const jsonIndex = args.findIndex((arg) => arg === "--json");
  if (jsonIndex >= 0) {
    const raw = args[jsonIndex + 1] ?? "{}";
    const parsed = JSON.parse(raw) as { dryRun?: unknown };
    if (typeof parsed.dryRun === "boolean") dryRun = parsed.dryRun;
  }

  const db = await import("../lib/db");
  await db.ensureSchema();
  const { runBillingSweep } = await import("../lib/billing");
  const result = await runBillingSweep(new Date(), { dryRun });
  console.log(JSON.stringify(result, null, 2));
}

main().catch((err) => {
  console.error("KID-2544 billing sweep failed:", err);
  process.exit(1);
});
