import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const wrangler = createRequire(require.resolve("wrangler/package.json"));
const { Miniflare } = wrangler("miniflare");
const { build } = wrangler("esbuild");
const root = path.resolve(import.meta.dirname, "../../..");

test("real D1 policy preserves guest play through coexistence and isolates account authority", { timeout: 120000 }, async () => {
  const bundle = await build({
    stdin: {
      contents: `export { GameRoomDO } from './packages/api-handler/src/game-room-do.ts';
import { handleApiRequest } from './packages/api-handler/src/index.ts';
export default { fetch: handleApiRequest };`,
      resolveDir: root,
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
  });
  const runtime = new Miniflare({
    modules: true,
    script: bundle.outputFiles[0].text,
    compatibilityDate: "2026-03-12",
    d1Databases: ["DB"],
    durableObjects: { GAME_ROOMS: { className: "GameRoomDO", useSQLite: true } },
    bindings: { AUTH_ENABLED: "true", AUTH_ALLOWED_ORIGINS: "https://test" },
  });
  try {
    const db = await runtime.getD1Database("DB");
    for (const name of (await readdir(path.join(root, "db/migrations"))).filter(name => name.endsWith(".sql")).sort())
      await db.exec((await readFile(path.join(root, "db/migrations", name), "utf8")).replace(/--[^\n]*/g, "").replace(/\s+/g, " "));

    const seed = async (id, digit) => {
      const token = String(digit).repeat(64), context = String(digit + 4).repeat(64), now = Date.now();
      const username = digit === 1 ? "canary_user" : "ordinary_user";
      await db.prepare("INSERT INTO accounts(account_id,username,username_canonical,display_name,created_at,password_hash) VALUES(?,?,?,?,?,?)")
        .bind(id, username, username, username, now, "synthetic").run();
      await db.prepare("INSERT INTO account_sessions VALUES(?,?,1,?,?,?,?,NULL)")
        .bind(createHash("sha256").update(token).digest("hex"), id, context, now, now, now + 86400000).run();
      return { id, token, context };
    };
    const canary = await seed("canary-account-1234", 1);
    const ordinary = await seed("ordinary-account-1234", 2);
    const request = async (route, { actor = null, identityId = null, gameId = null, authVersion = 3 } = {}) => {
      const body = { protocolVersion: 2, ...(gameId ? { gameId } : {}), ...(identityId ? { identityId } : {}), selfPlayMode: true };
      const response = await runtime.dispatchFetch(`https://test${route}`, {
        method: "POST",
        headers: {
          Origin: "https://test",
          "Content-Type": "application/json",
          ...(actor ? {
            "X-Righelt-Auth": "1",
            "X-Righelt-Auth-Version": String(authVersion),
            "X-Righelt-Session": actor.context,
            Cookie: `__Host-righelt_session=${actor.token}`,
          } : {}),
        },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    };

    const guestOnly = await request("/api/shell/games", { identityId: "guest-one", gameId: "guest-only" });
    assert.equal(guestOnly.status, 200, JSON.stringify(guestOnly.body));
    assert.equal(guestOnly.body.game.ownershipMode, "legacy_guest");
    assert.equal((await request("/api/shell/games", { actor: ordinary, gameId: "account-too-early" })).status, 503);

    await db.prepare("UPDATE account_cutover SET maintenance=1,account_play_enabled=1,account_services_available=1,canary_account_id=? WHERE singleton=1")
      .bind(canary.id).run();
    assert.equal((await request("/api/shell/games", { identityId: "guest-paused", gameId: "guest-paused" })).status, 503);
    assert.equal((await request("/api/shell/games", { actor: ordinary, gameId: "ordinary-paused" })).status, 503);
    const privateCanary = await request("/api/shell/games", { actor: canary, gameId: "private-canary" });
    assert.equal(privateCanary.status, 200, JSON.stringify(privateCanary.body));
    assert.equal(privateCanary.body.game.ownershipMode, "account_v1");

    await db.prepare("UPDATE account_cutover SET phase='coexistence',account_launched_at=1 WHERE singleton=1").run();
    assert.equal((await request("/api/shell/games", { identityId: "still-paused", gameId: "still-paused" })).status, 503);
    await db.prepare("UPDATE account_cutover SET maintenance=0 WHERE singleton=1").run();
    const publicGuest = await request("/api/shell/games", { identityId: "guest-public", gameId: "guest-public" });
    const publicAccount = await request("/api/shell/games", { actor: ordinary, gameId: "account-public" });
    assert.equal(publicGuest.status, 200, JSON.stringify(publicGuest.body));
    assert.equal(publicGuest.body.game.ownershipMode, "legacy_guest");
    assert.equal(publicAccount.status, 200, JSON.stringify(publicAccount.body));
    assert.equal(publicAccount.body.game.ownershipMode, "account_v1");
    assert.equal((await request("/api/shell/games", { actor: ordinary, gameId: "old-client", authVersion: 2 })).status, 426);

    const representation = await db.prepare("SELECT event_seq,gameplay_revision FROM live_games WHERE game_id=?").bind("account-public").first();
    await db.prepare("INSERT INTO storage_lifecycle_permits VALUES(?1,'restore',?2,1)").bind("account-public", representation.event_seq).run();
    await db.prepare("UPDATE live_games SET state_json=state_json,commit_base_event_seq=NULL WHERE game_id=?").bind("account-public").run();
    await assert.rejects(
      db.prepare("UPDATE live_games SET gameplay_revision=gameplay_revision+1 WHERE game_id=?").bind("account-public").run(),
      /play_policy_write_denied/,
    );
    await db.prepare("DELETE FROM storage_lifecycle_permits WHERE game_id=?").bind("account-public").run();
    await db.prepare("INSERT INTO storage_lifecycle_permits VALUES(?1,'archive',?2,1)").bind("account-public", representation.event_seq).run();
    await db.prepare("UPDATE live_games SET event_seq=event_seq+1,commit_base_event_seq=event_seq WHERE game_id=?").bind("account-public").run();
    await db.prepare("DELETE FROM storage_lifecycle_permits WHERE game_id=?").bind("account-public").run();
    const represented = await db.prepare("SELECT event_seq,gameplay_revision FROM live_games WHERE game_id=?").bind("account-public").first();
    assert.equal(represented.event_seq, representation.event_seq + 1);
    assert.equal(represented.gameplay_revision, representation.gameplay_revision);

    await db.prepare("UPDATE account_cutover SET account_services_available=0 WHERE singleton=1").run();
    assert.equal((await request("/api/shell/games", { actor: ordinary, gameId: "account-outage" })).status, 503);
    assert.equal((await request("/api/shell/games", { identityId: "guest-outage", gameId: "guest-outage" })).status, 200);
    await assert.rejects(
      db.prepare("UPDATE account_cutover SET phase='account_only',guest_play_enabled=0,guest_disabled_at=2 WHERE singleton=1").run(),
      /account_only_not_authorized/,
    );
  } finally {
    await runtime.dispose();
  }
});
