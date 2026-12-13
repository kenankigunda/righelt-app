// Operator-only D1 control. No HTTP administration endpoint is deployed.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
export function cutoverSql(action, canaryId) {
  if (action === "provision")
    return "UPDATE account_cutover SET maintenance=1,account_play_enabled=0,account_services_available=1 WHERE singleton=1 AND phase='guest_only' AND canary_account_id IS NULL;";
  if (action === "prepare-canary") {
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(canaryId || ""))
      throw Error("A reviewed immutable canary account ID is required");
    return `UPDATE account_cutover SET maintenance=1,canary_account_id=COALESCE(canary_account_id,'${canaryId}'),account_play_enabled=1,account_services_available=1 WHERE singleton=1 AND phase='guest_only' AND (canary_account_id IS NULL OR canary_account_id='${canaryId}') AND EXISTS(SELECT 1 FROM accounts WHERE account_id='${canaryId}');`;
  }
  if (action === "pause")
    return "UPDATE account_cutover SET maintenance=1 WHERE singleton=1;";
  if (action === "launch")
    return "UPDATE account_cutover SET phase='coexistence',account_launched_at=COALESCE(account_launched_at,CAST(unixepoch('subsec')*1000 AS INTEGER)),maintenance=1 WHERE singleton=1 AND phase IN ('guest_only','coexistence') AND canary_account_id IS NOT NULL AND account_play_enabled=1 AND account_services_available=1;";
  if (action === "reopen")
    return "UPDATE account_cutover SET maintenance=0 WHERE singleton=1 AND phase='coexistence' AND account_play_enabled=1 AND account_services_available=1;";
  if (action === "guest-rollback")
    return "UPDATE account_cutover SET account_play_enabled=0,account_services_available=0 WHERE singleton=1 AND phase='coexistence' AND maintenance=1;";
  if (action === "reopen-guest")
    return "UPDATE account_cutover SET maintenance=0 WHERE singleton=1 AND phase='coexistence' AND account_play_enabled=0 AND account_services_available=0;";
  if (action === "status")
    return "SELECT policy_version,phase,guest_play_enabled,account_play_enabled,account_services_available,maintenance,canary_account_id,account_launched_at,guest_disabled_at FROM account_cutover WHERE singleton=1;";
  throw Error(
    "Use status, pause, provision, prepare-canary, launch, reopen, guest-rollback or reopen-guest; account_only and guest deletion are forbidden",
  );
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const action = process.argv[2],
      sql = cutoverSql(action, process.env.ACCOUNT_CANARY_ID);
    if (!process.argv.includes("--remote"))
      throw Error(
        "Explicit --remote required; review the runbook and current policy status before mutation",
      );
    const db = process.env.CLOUDFLARE_D1_DB_NAME;
    if (!db) throw Error("CLOUDFLARE_D1_DB_NAME required");
    const result = spawnSync(
      "pnpm",
      [
        "exec",
        "wrangler",
        "d1",
        "execute",
        db,
        "--config",
        path.resolve("apps/api/wrangler.toml"),
        "--remote",
        "--command",
        sql,
      ],
      { stdio: "inherit" },
    );
    process.exitCode = result.status ?? 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
