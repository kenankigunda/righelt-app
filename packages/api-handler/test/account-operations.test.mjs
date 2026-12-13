import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { boundarySmoke } from "../../../scripts/deploy-boundary-smoke.mjs";
import { cutoverSql } from "../../../scripts/account-cutover.mjs";
import { validateDeployment, validateStorageDeployment, wranglerEnvironment } from "../../../scripts/deploy-account-services.mjs";
import { accountSmoke } from "../../../scripts/account-smoke.mjs";
const preparedStorageGeneration=/^STORAGE_GENERATION\s*=\s*"([^"]*)"/m.exec(readFileSync(new URL("../../../apps/api/wrangler.toml",import.meta.url),"utf8"))?.[1]||"reset-test";
const deploymentRevision = "a".repeat(40);
const origin = "https://site.test",
  privateOrigin = "https://api.test";
test("Wrangler receives credentials without the application origin override or parent mutation", () => {
  const env = { CLOUDFLARE_API_BASE_URL: privateOrigin, CLOUDFLARE_API_TOKEN: "synthetic-token", CLOUDFLARE_ACCOUNT_ID: "synthetic-account", PATH: "/synthetic/path" };
  const child = wranglerEnvironment(env);
  assert.deepEqual(child, { CLOUDFLARE_API_TOKEN: "synthetic-token", CLOUDFLARE_ACCOUNT_ID: "synthetic-account", PATH: "/synthetic/path" });
  assert.equal(env.CLOUDFLARE_API_BASE_URL, privateOrigin);
});
for (const enabled of ["false", "true"]) test(`deployment CLI isolates Wrangler's endpoint for every command with auth ${enabled}`, () => {
  const directory = mkdtempSync(path.join(tmpdir(), "righelt-deploy-env-"));
  try {
    const receipt = path.join(directory, "calls.jsonl");
    writeFileSync(path.join(directory, "pnpm"), `#!${process.execPath}\n` + `
      const fs = require("node:fs");
      fs.appendFileSync(process.env.TEST_DEPLOY_RECEIPT, JSON.stringify({
        args: process.argv.slice(2), override: process.env.CLOUDFLARE_API_BASE_URL ?? null,
        token: process.env.CLOUDFLARE_API_TOKEN, account: process.env.CLOUDFLARE_ACCOUNT_ID,
        config: process.argv.includes("deploy") ? fs.readFileSync(process.argv[process.argv.indexOf("--config")+1], "utf8") : null,
        input: process.argv.includes("bulk") ? JSON.parse(fs.readFileSync(0, "utf8")) : null,
      }) + "\\n");
    `, { mode: 0o755 });
    const env = {
      PATH: directory, TEST_DEPLOY_RECEIPT: receipt, DEPLOY_SHA: deploymentRevision,
      RIGHELT_SITE_ORIGIN: origin, CLOUDFLARE_API_BASE_URL: privateOrigin, RIGHELT_STORAGE_GENERATION:preparedStorageGeneration,
      CLOUDFLARE_API_TOKEN: "synthetic-token", CLOUDFLARE_ACCOUNT_ID: "synthetic-account",
      RIGHELT_AUTH_ENABLED: enabled, AUTH_HMAC_SECRET: "a".repeat(64),
      TURNSTILE_SECRET: "synthetic-challenge", AUTH_TURNSTILE_SITE_KEY: "public-key",
      ACCOUNT_SMOKE_USERNAME: "synthetic-canary", ACCOUNT_SMOKE_PASSWORD: "synthetic-password",
      ACCOUNT_SMOKE_LEGACY_GAME_ID: "legacy",
    };
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("../../../scripts/deploy-account-services.mjs", import.meta.url))], { env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const calls = readFileSync(receipt, "utf8").trim().split("\n").map(line => JSON.parse(line));
    assert.equal(calls.length, enabled === "true" ? 4 : 3);
    for (const call of calls) {
      assert.equal(call.override, null, "application origin must not replace Cloudflare's management endpoint");
      assert.equal(call.token, env.CLOUDFLARE_API_TOKEN);
      assert.equal(call.account, env.CLOUDFLARE_ACCOUNT_ID);
      assert.deepEqual(call.args.slice(0, 2), ["exec", "wrangler"]);
    }
    assert.deepEqual(calls.slice(0, 2).map(call => call.args.slice(2, 5)), [
      ["deploy", "--config", "apps/auth-hash/wrangler.toml"],
      ["deploy", "--config", "apps/auth/wrangler.toml"],
    ]);
    assert.deepEqual(calls[2].args.slice(2,4), ["deploy", "--config"]);
    assert.match(calls[2].args[4], /^apps\/api\/\.archive-deploy-\d+\.toml$/);
    assert.match(calls[2].config, /STORAGE_ARCHIVE_MODE = "disabled"/);
    assert.match(calls[2].config, /crons = \[\]/);
    assert.equal(calls[2].args[calls[2].args.indexOf("--tag")+1], deploymentRevision);
    assert.ok(calls[2].args.includes(`AUTH_ENABLED:${enabled}`));
    assert.ok(calls[2].args.includes(`AUTH_ALLOWED_ORIGINS:${origin}`));
    if (enabled === "true") assert.deepEqual(calls[3].input, { AUTH_HMAC_SECRET: env.AUTH_HMAC_SECRET, TURNSTILE_SECRET: env.TURNSTILE_SECRET });
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
test("deployment boundary requires provider rejection, never timeout or arbitrary failure", async () => {
  const run = (result) =>
    boundarySmoke({
      origin,
      privateOrigin,
      expectedCommit: deploymentRevision,
      fetcher: async (url) =>
        url.origin === origin
          ? url.pathname === "/main.js"
            ? new Response(`globalThis.__righeltClientBuild = "${deploymentRevision}"; // RIGHELT_CLIENT_BUILD`)
            : Response.json({ ok: true, bindings: { db: true, gameRooms: true } })
          : typeof result === "function"
            ? result()
            : result,
    });
  for (const status of [403, 404])
    assert.equal(
      (
        await run(
          new Response("", { status, headers: { server: "cloudflare" } }),
        )
      ).ok,
      true,
    );
  for (const status of [200, 301, 403, 500, 503])
    await assert.rejects(run(new Response("", { status })), /route rejection/);
  for (const code of ["ENOTFOUND", "ETIMEDOUT", "ECONNRESET"])
    await assert.rejects(
      run(() => {
        throw Object.assign(Error("network"), { code });
      }),
      /could not be verified/,
    );
});
test("preparation smoke requires closed maintenance and enabled credentials", async () => {
  for (const maintenance of [false, true]) {
    const work = boundarySmoke({
      origin,
      privateOrigin,
      expectedCommit: deploymentRevision,
      preparation: true,
      fetcher: async (url) =>
        url.origin === privateOrigin
          ? new Response("", { status: 404, headers: { "cf-ray": "fixture" } })
          : url.pathname === "/main.js"
            ? new Response(`globalThis.__righeltClientBuild = "${deploymentRevision}"; // RIGHELT_CLIENT_BUILD`)
          : Response.json(
              url.pathname === "/api/health"
                ? { ok: true, bindings: { db: true, gameRooms: true } }
                : {
                    phase: "guest_only",
                    guestPlayEnabled: true,
                    accountPlayEnabled: false,
                    accountServicesAvailable: true,
                    maintenance,
                  },
            ),
    });
    if (maintenance) assert.equal((await work).ok, true);
    else await assert.rejects(work, /remain guest-only/);
  }
});
test("operator exposes no downgrade command and validates immutable ID before building SQL", () => {
  for (const action of ["activate", "reset", "deactivate", "rollback", "account-only", "purge"])
    assert.throws(() => cutoverSql(action), /forbidden/);
  assert.match(cutoverSql("provision"), /account_play_enabled=0,account_services_available=1/);
  assert.throws(() => cutoverSql("prepare-canary", "x'; DROP TABLE accounts"));
  assert.match(cutoverSql("prepare-canary", "a".repeat(32)), /account_play_enabled=1/);
  assert.match(cutoverSql("launch"), /account_launched_at=COALESCE/);
  assert.doesNotMatch(cutoverSql("reopen"), /activated_at\s*=/);
  assert.match(cutoverSql("guest-rollback"), /account_play_enabled=0,account_services_available=0/);
  assert.match(cutoverSql("guest-rollback"), /maintenance=1/);
  assert.match(cutoverSql("reopen-guest"), /account_play_enabled=0 AND account_services_available=0/);
});
function smokeFixture({
  cookiePath = "/",
  revoke = true,
  wrongContext = 409,
  legacyWritable = false,
  legacyWriteStatus = 403,
  legacyWriteError = "legacy_read_only",
  storageGeneration = "",
} = {}) {
  let sequence = 0;
  let guestId = null;
  const sessions = new Map(),
    calls = [];
  const fetcher = async (url, init) => {
    const route = url.pathname,
      body = init.body ? JSON.parse(init.body) : null;
    calls.push({ route, headers: init.headers });
    const token = init.headers.Cookie?.split("=")[1],
      session = sessions.get(token);
    let status = 200,
      data = { ok: true },
      cookie;
    if (route === "/api/shell/bootstrap")
      data = { phase:"coexistence",guestPlayEnabled:true,accountPlayEnabled:true,accountServicesAvailable:true,accountsRequired:false,storageGeneration };
    else if(route==="/api/shell/games"&&body?.identityId?.startsWith("coexistence-guest-")){
      guestId=body.gameId;
      data={game:{id:guestId,ownershipMode:"legacy_guest",gameplayRevision:0,board:{state:{turnIndex:0}},legalActions:[{type:"move",from:{row:0,col:0},to:{row:0,col:1}}],moves:[]}};
    }else if(guestId&&route===`/api/shell/games/${guestId}/apply`){
      data={accepted:true,game:{id:guestId,ownershipMode:"legacy_guest",moves:[{}]}};
    }else if(guestId&&route===`/api/shell/games/${guestId}`){
      data={game:{id:guestId,ownershipMode:"legacy_guest",moves:[{}]}};
    }
    else if (route === "/api/auth/login" || route === "/api/auth/password") {
      if (route.endsWith("/password") && revoke) sessions.clear();
      const next = String(++sequence),
        context = "ctx" + next;
      sessions.set(next, context);
      cookie = `__Host-righelt_session=${next}; Secure; HttpOnly; SameSite=Lax; Path=${cookiePath}`;
      data = {
        authenticated: true,
        contextId: context,
      };
    } else if (route === "/api/auth/session")
      data = { authenticated: !!session };
    else if (route === "/api/auth/logout") sessions.delete(token);
    else if (init.headers["X-Righelt-Session"] === "wrong-context")
      status = wrongContext;
    else if (body?.identityId === "forged") status = 403;
    else if (route === "/api/shell/games/legacy/live") {
      status = legacyWritable ? 200 : legacyWriteStatus;
      data = { error: legacyWriteError };
    } else
      data = {
        game: {
          id: "game",
          ownershipMode: route.endsWith("/legacy")
            ? "legacy_guest"
            : "account_v1",
          myRole: "Player 1",
          canRecordMove: !route.endsWith("/legacy"),
        },
      };
    return Response.json(data, {
      status,
      headers: {
        "Cache-Control": "no-store",
        ...(cookie ? { "Set-Cookie": cookie } : {}),
      },
    });
  };
  return { fetcher, calls };
}
test("account smoke proves distinct browser jars, guarded contexts, legacy protection and revocation", async () => {
  const fixture = smokeFixture();
  const result = await accountSmoke({
    origin,
    username: "canary",
    password: "synthetic password",
    legacyGameId: "legacy",
    fetcher: fixture.fetcher,
  });
  assert.equal(result.ok, true);
  assert.ok(result.checks.includes("wrong-mode guest view-only"));
  assert.ok(result.checks.includes("signed-out guest create/play/reload"));
  const legacyRead = fixture.calls.find((c) => c.route === "/api/shell/games/legacy");
  assert.equal(legacyRead.headers.Cookie, "");
  assert.ok(fixture.calls.some((c) => c.route === "/api/shell/games/legacy/live"));
  const reads = fixture.calls.filter((c) => c.route === "/api/auth/session");
  assert.ok(new Set(reads.map((c) => c.headers.Cookie)).size >= 2);
});
test("account smoke fails unsafe cookie paths, missing revocation and accepted stale context/legacy writes", async () => {
  for (const options of [
    { cookiePath: "/api" },
    { revoke: false },
    { wrongContext: 200 },
    { legacyWritable: true },
  ])
    await assert.rejects(
      accountSmoke({
        origin,
        username: "canary",
        password: "synthetic password",
        legacyGameId: "legacy",
        fetcher: smokeFixture(options).fetcher,
      }),
    );
});

test("account smoke requires the authorization boundary status and reports sanitized divergence", async () => {
  await assert.rejects(
    accountSmoke({
      origin,
      username: "canary",
      password: "synthetic password",
      legacyGameId: "legacy",
      fetcher: smokeFixture({ legacyWriteStatus: 409 }).fetcher,
    }),
    /status=409, error=legacy_read_only/,
  );
  const secretLikeError = "credential=must-not-reach-logs";
  await assert.rejects(
    accountSmoke({
      origin,
      username: "canary",
      password: "synthetic password",
      legacyGameId: "legacy",
      fetcher: smokeFixture({ legacyWriteError: secretLikeError }).fetcher,
    }),
    (error) => {
      assert.match(error.message, /status=403, error=unexpected_error/);
      assert.doesNotMatch(error.message, /must-not-reach-logs/);
      return true;
    },
  );
});

test("deployment configuration fails before writes for missing credentials or invalid preparation", () => {
  const env = {
    RIGHELT_SITE_ORIGIN: origin, CLOUDFLARE_API_BASE_URL: privateOrigin,
    RIGHELT_AUTH_ENABLED: "true",
    AUTH_HMAC_SECRET: "a".repeat(64),
    TURNSTILE_SECRET: "synthetic",
    AUTH_TURNSTILE_SITE_KEY: "public",
  };
  assert.throws(() => validateDeployment(env), /canary/);
  assert.equal(
    validateDeployment({ ...env, PREPARE_ACCOUNTS: "true" }).enabled,
    "true",
  );
  assert.throws(
    () =>
      validateDeployment({
        ...env,
        PREPARE_ACCOUNTS: "true",
        RIGHELT_AUTH_ENABLED: "false",
      }),
    /requires enabled/,
  );
  assert.throws(
    () =>
      validateDeployment({
        ...env,
        PREPARE_ACCOUNTS: "true",
        AUTH_HMAC_SECRET: "",
      }),
    /secret/,
  );
});


test("account smoke rejects missing or blank legacy proof before any network calls", async () => {
  for (const legacyGameId of [undefined, null, "", " ", "\t\n"]) {
    const fixture = smokeFixture();
    await assert.rejects(accountSmoke({
      origin, username: "canary", password: "synthetic password",
      legacyGameId, fetcher: fixture.fetcher,
    }), /ACCOUNT_SMOKE_LEGACY_GAME_ID/);
    assert.deepEqual(fixture.calls, []);
  }
});

test("ordinary enabled deployment requires legacy proof; disabled and preparation remain valid", () => {
  const env = {
    RIGHELT_SITE_ORIGIN: origin, CLOUDFLARE_API_BASE_URL: privateOrigin, RIGHELT_AUTH_ENABLED: "true",
    AUTH_HMAC_SECRET: "a".repeat(64), TURNSTILE_SECRET: "synthetic",
    AUTH_TURNSTILE_SITE_KEY: "public", ACCOUNT_SMOKE_USERNAME: "canary",
    ACCOUNT_SMOKE_PASSWORD: "synthetic password",
  };
  for (const ACCOUNT_SMOKE_LEGACY_GAME_ID of [undefined, "", " ", "\t\n"]) {
    const candidate = { ...env, ACCOUNT_SMOKE_LEGACY_GAME_ID };
    assert.throws(() => validateDeployment(candidate), /ACCOUNT_SMOKE_LEGACY_GAME_ID/);
    assert.equal(validateDeployment({ ...candidate, PREPARE_ACCOUNTS: "true" }).enabled, "true");
    assert.equal(validateDeployment({ ...candidate, RIGHELT_AUTH_ENABLED: "false" }).enabled, "false");
  }
  assert.equal(validateDeployment({ ...env, ACCOUNT_SMOKE_LEGACY_GAME_ID: "legacy" }).enabled, "true");
});


test("deployment CLI rejects absent legacy proof before invoking deployment tooling", () => {
  for (const legacyGameId of [undefined, "", " ", "\t\n"]) {
    const env = {
      PATH: "", RIGHELT_SITE_ORIGIN: origin, CLOUDFLARE_API_BASE_URL: privateOrigin, RIGHELT_AUTH_ENABLED: "true",
      AUTH_HMAC_SECRET: "a".repeat(64), TURNSTILE_SECRET: "synthetic",
      AUTH_TURNSTILE_SITE_KEY: "public", ACCOUNT_SMOKE_USERNAME: "canary",
      ACCOUNT_SMOKE_PASSWORD: "synthetic password",
      ...(legacyGameId === undefined ? {} : { ACCOUNT_SMOKE_LEGACY_GAME_ID: legacyGameId }),
    };
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("../../../scripts/deploy-account-services.mjs", import.meta.url))], { env, encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /ACCOUNT_SMOKE_LEGACY_GAME_ID/);
    assert.doesNotMatch(result.stderr, /deployment command failed/);
  }
});

test("deployment workflow supplies legacy proof to preflight, deploy and smoke", () => {
  const workflow = readFileSync(new URL("../../../.github/workflows/deploy.yml", import.meta.url), "utf8");
  for (const name of ["Preflight configuration check", "Deploy private authentication services and API", "Verify authenticated canary account"]) {
    const step = workflow.split(`- name: ${name}\n`)[1]?.split("\n      - name:")[0];
    assert.ok(step, name);
    assert.match(step, /ACCOUNT_SMOKE_LEGACY_GAME_ID: \$\{\{ vars\.ACCOUNT_SMOKE_LEGACY_GAME_ID \}\}/);
  }
});


test("deployment shares the explicit origin or canonical Pages fallback across preflight and all smoke gates", async () => {
  const workflow = readFileSync(new URL("../../../.github/workflows/deploy.yml", import.meta.url), "utf8");
  const expression = /^    env:\n      RIGHELT_SITE_ORIGIN: \$\{\{ (.+) \}\}$/m.exec(workflow)?.[1];
  assert.equal(expression, "vars.RIGHELT_SITE_ORIGIN || format('https://{0}.pages.dev', vars.CLOUDFLARE_PAGES_PROJECT)");
  assert.equal((workflow.match(/RIGHELT_SITE_ORIGIN:/g) || []).length, 1, "steps inherit the single job-level origin");
  assert.match(workflow, /if \[ -z "\$CLOUDFLARE_PAGES_PROJECT" \]; then/);
  for (const name of ["Preflight configuration check", "Deploy private authentication services and API", "Verify public Pages and private API boundaries", "Verify authenticated canary account", "Verify account preparation remains closed"])
    assert.ok(workflow.includes(`- name: ${name}\n`), name);
  assert.match(workflow, /if: vars\.RIGHELT_AUTH_ENABLED == 'true' && !inputs\.prepare_accounts/);
  assert.match(workflow, /if: inputs\.prepare_accounts/);

  // The exact expression above locks GitHub's short-circuit selection. Exercise its
  // two resulting origins against real preflight and public/private smoke logic.
  for (const selectedOrigin of ["https://righelt-dev.pages.dev", "https://play.custom.test"]) {
    assert.deepEqual(validateDeployment({ RIGHELT_SITE_ORIGIN: selectedOrigin, CLOUDFLARE_API_BASE_URL: privateOrigin }), { enabled: "false", origin: selectedOrigin });
    const cli = spawnSync(process.execPath, [fileURLToPath(new URL("../../../scripts/deploy-account-services.mjs", import.meta.url)), "--check-only"], { env: { PATH: "", DEPLOY_SHA: deploymentRevision, RIGHELT_SITE_ORIGIN: selectedOrigin, CLOUDFLARE_API_BASE_URL: privateOrigin, RIGHELT_STORAGE_GENERATION:preparedStorageGeneration }, encoding: "utf8" });
    assert.equal(cli.status, 0, cli.stderr);
    const calls = [];
    assert.deepEqual(await boundarySmoke({ origin: selectedOrigin, privateOrigin, expectedCommit: deploymentRevision, fetcher: async url => {
      calls.push(url.href);
      return url.origin === selectedOrigin
        ? url.pathname === "/main.js"
          ? new Response(`globalThis.__righeltClientBuild = "${deploymentRevision}"; // RIGHELT_CLIENT_BUILD`)
          : Response.json({ ok: true, bindings: { db: true, gameRooms: true } })
        : new Response("", { status: 404, headers: { server: "cloudflare" } });
    } }), { ok: true });
    assert.deepEqual(calls, [`${selectedOrigin}/api/health`, `${privateOrigin}/api/health`, `${selectedOrigin}/main.js`]);
    assert.throws(() => validateDeployment({ RIGHELT_SITE_ORIGIN: selectedOrigin, CLOUDFLARE_API_BASE_URL: privateOrigin, RIGHELT_AUTH_ENABLED: "true" }), /secret/);
  }
  for (const invalidOrigin of ["http://custom.test", "https://custom.test/path", "https://custom.test/", "https://a.test,https://b.test"]) {
    assert.throws(() => validateDeployment({ RIGHELT_SITE_ORIGIN: invalidOrigin }));
    let calls = 0;
    await assert.rejects(boundarySmoke({ origin: invalidOrigin, privateOrigin, fetcher: async () => { calls++; } }));
    assert.equal(calls, 0, "invalid explicit origin cannot proceed to a smoke request");
  }
});

test('both deployment origins fail preflight and smoke before side effects', async () => {
 for(const setting of ['RIGHELT_SITE_ORIGIN','CLOUDFLARE_API_BASE_URL']) {
  for(const invalid of [undefined,'','https://host.test/','https://host.test/path','http://host.test','https://user:password@host.test','https://host.test?x=1','https://host.test#fragment','invalid']) {
   const env={RIGHELT_SITE_ORIGIN:origin,CLOUDFLARE_API_BASE_URL:privateOrigin,[setting]:invalid};
   assert.throws(()=>validateDeployment(env),new RegExp(setting));
   const cli=spawnSync(process.execPath,[fileURLToPath(new URL('../../../scripts/deploy-account-services.mjs',import.meta.url))],{env:{PATH:'',...Object.fromEntries(Object.entries(env).filter(([,v])=>v!==undefined))},encoding:'utf8'});
   assert.equal(cli.status,1);assert.match(cli.stderr,new RegExp(setting));assert.doesNotMatch(cli.stderr,/deployment command failed/);
   let calls=0;
   await assert.rejects(boundarySmoke({origin:env.RIGHELT_SITE_ORIGIN,privateOrigin:env.CLOUDFLARE_API_BASE_URL,fetcher:async()=>{calls++;}}),new RegExp(setting));
   assert.equal(calls,0);
  }
 }
});
test('workflow passes the private origin to both preflight and deployment validation',()=>{
 const workflow=readFileSync(new URL('../../../.github/workflows/deploy.yml',import.meta.url),'utf8');
 for(const name of ['Preflight configuration check','Deploy private authentication services and API']) {
  const step=workflow.split(`- name: ${name}\n`)[1]?.split('\n      - name:')[0];
  assert.match(step,/CLOUDFLARE_API_BASE_URL: \$\{\{ vars\.CLOUDFLARE_API_BASE_URL \}\}/);
 }
});

test("authenticated deployment canary propagates generation to both browser jars",async()=>{
 const fixture=smokeFixture({storageGeneration:"reset-test"});
 await accountSmoke({origin,username:"canary",password:"synthetic password",legacyGameId:"legacy",fetcher:fixture.fetcher});
 for(const call of fixture.calls.filter(c=>c.route!=="/api/shell/bootstrap"))assert.equal(call.headers["X-Righelt-Storage-Generation"],"reset-test");
});
test("storage deployment requires matching migration target and reset generation",()=>{
 const config='database_name = "righelt-db-prod"';
 assert.throws(()=>validateStorageDeployment({DEPLOY_SHA:deploymentRevision},config),/generation/i);
 assert.throws(()=>validateStorageDeployment({DEPLOY_SHA:deploymentRevision,RIGHELT_STORAGE_GENERATION:"reset",CLOUDFLARE_D1_DB_NAME:"righelt-db-dev"},config),/differs/);
 assert.throws(()=>validateStorageDeployment({DEPLOY_SHA:deploymentRevision,RIGHELT_STORAGE_GENERATION:"reset",RIGHELT_STORAGE_COMPRESSION:"yes"},config),/compression/);
 validateStorageDeployment({DEPLOY_SHA:deploymentRevision,RIGHELT_STORAGE_GENERATION:"reset",CLOUDFLARE_D1_DB_NAME:"DB"},config);
 assert.throws(()=>validateStorageDeployment({DEPLOY_SHA:deploymentRevision,RIGHELT_STORAGE_GENERATION:"different"},config+'\nSTORAGE_GENERATION = "reset"'),/differs/);
});

test('paused automatic deployments cannot start or cancel the manual rollout',()=>{
 const workflow=readFileSync(new URL('../../../.github/workflows/deploy.yml',import.meta.url),'utf8');
 const job=workflow.split('  deploy:\n')[1];
 assert.ok(job,'Deployment job exists');
 assert.match(job,/github\.event_name == 'workflow_dispatch' \|\|/);
 assert.match(job,/github\.event_name == 'workflow_run' &&\s+vars\.RIGHELT_AUTOMATIC_DEPLOYS == 'true' &&/);
 assert.doesNotMatch(workflow.split('jobs:\n')[0],/^concurrency:/m,'Skipped automatic runs must not join deployment concurrency');
 assert.match(job,/    concurrency:\n      group: deploy-main\n      cancel-in-progress: true/);
});
