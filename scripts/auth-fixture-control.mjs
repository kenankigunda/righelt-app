// Local test control only. Retry only fixed, idempotent fixture assignments.
const operations = new Map([
  ["/provision-accounts", "UPDATE account_cutover SET maintenance=1,account_play_enabled=0,account_services_available=1 WHERE singleton=1 AND phase='guest_only' AND canary_account_id IS NULL"],
  ["/prepare-canary", "UPDATE account_cutover SET maintenance=1,account_play_enabled=1,account_services_available=1,canary_account_id=(SELECT account_id FROM accounts WHERE username_canonical='cutover_canary') WHERE singleton=1 AND phase='guest_only'"],
  ["/launch-coexistence", "UPDATE account_cutover SET phase='coexistence',account_launched_at=COALESCE(account_launched_at,CAST(unixepoch('subsec')*1000 AS INTEGER)),maintenance=1 WHERE singleton=1 AND canary_account_id=(SELECT account_id FROM accounts WHERE username_canonical='cutover_canary')"],
  ["/maintenance-on", "UPDATE account_cutover SET maintenance=1 WHERE singleton=1"],
  ["/maintenance-off", "UPDATE account_cutover SET maintenance=0 WHERE singleton=1 AND phase='coexistence'"],
  ["/guest-rollback", "UPDATE account_cutover SET account_play_enabled=0,account_services_available=0 WHERE singleton=1 AND phase='coexistence' AND maintenance=1"],
  ["/reopen-guest", "UPDATE account_cutover SET maintenance=0 WHERE singleton=1 AND phase='coexistence' AND account_play_enabled=0 AND account_services_available=0"],
  ["/restore-coexistence", "UPDATE account_cutover SET maintenance=0,account_play_enabled=1,account_services_available=1 WHERE singleton=1 AND phase='coexistence' AND canary_account_id IS NOT NULL"],
  ["/reset-limits", "DELETE FROM account_rate_limits"],
  ["/expire-sessions", "UPDATE account_sessions SET expires_at = created_at + 1, last_activity_at = created_at"],
]);
export const authFixtureSql = () => [...operations.values()];
export const authFixtureSqlFor = operation => operations.get(operation) ?? null;
const retryableOperations = new Set(["/reset-limits", "/maintenance-on", "/maintenance-off", "/guest-rollback", "/reopen-guest", "/restore-coexistence"]);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

export function createAuthFixtureControl(execute, { sleep = delay } = {}) {
  let busy = false;
  return async (request, response) => {
    const sql = operations.get(request.url);
    if (request.method !== "POST" || request.headers.origin || !sql) {
      response.writeHead(404).end(); return;
    }
    if (busy) { response.writeHead(409).end(); return; }
    busy = true;
    try {
      for (let attempt = 0; ; attempt++) {
        try { await execute(sql, request.url); break; }
        catch (error) {
          // Inspect captured subprocess diagnostics, never generic HTTP failures.
          if (!retryableOperations.has(request.url) || attempt >= 3 ||
              !/\bSQLITE_BUSY\b/.test(error?.stderr ?? "")) throw error;
          await sleep(250 * (attempt + 1));
        }
      }
      response.writeHead(200).end("done");
    } catch { response.writeHead(500).end("Local fixture operation failed"); }
    finally { busy = false; }
  };
}
