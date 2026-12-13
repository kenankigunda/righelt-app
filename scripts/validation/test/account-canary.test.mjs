import assert from "node:assert/strict";
import test from "node:test";
import {
  accountCanary,
  assertPrivateCanaryBootstrap,
  assertRecoveredReceipt,
  validateCanaryConfig,
} from "../../account-canary.mjs";

const accountId = "5b4cc1df-e79c-468b-b6fc-c09790f79b07";
const expectedDeploySha = "2c3e8db81d667254ffdfc078da2802d303f68a14";
const expectedServerBuild = "c2a5cc98-e6c9-46af-bcc7-005cbc86768b";

test("production canary configuration is exact and secret-independent", () => {
  assert.equal(validateCanaryConfig({
    origin: "https://righelt.pages.dev",
    username: "canary",
    password: "protected",
    accountId,
    expectedDeploySha,
    expectedServerBuild,
    githubRef: "refs/heads/main",
    acknowledgement: "RUN_PRIVATE_CANARY",
  }).origin, "https://righelt.pages.dev");
  for (const patch of [
    { origin: "http://righelt.pages.dev" },
    { username: "" },
    { password: "" },
    { accountId: "mutable" },
    { expectedDeploySha: "main" },
    { expectedServerBuild: "latest" },
    { githubRef: "refs/heads/codex/operator" },
    { acknowledgement: "RUN" },
  ]) assert.throws(() => validateCanaryConfig({
    origin: "https://righelt.pages.dev",
    username: "canary",
    password: "protected",
    accountId,
    expectedDeploySha,
    expectedServerBuild,
    githubRef: "refs/heads/main",
    acknowledgement: "RUN_PRIVATE_CANARY",
    ...patch,
  }));
});

test("private canary policy stays guest-only and maintenance-fenced", () => {
  const policy = {
    phase: "guest_only",
    guestPlayEnabled: true,
    accountPlayEnabled: false,
    accountServicesAvailable: true,
    maintenance: true,
    storageGeneration: "generation",
  };
  assert.equal(assertPrivateCanaryBootstrap(policy), "generation");
  for (const patch of [
    { phase: "coexistence" },
    { guestPlayEnabled: false },
    { accountPlayEnabled: true },
    { accountServicesAvailable: false },
    { maintenance: false },
    { storageGeneration: "" },
  ]) assert.throws(() => assertPrivateCanaryBootstrap({ ...policy, ...patch }));
});

test("receipt recovery requires the exact fingerprint and one retained move", () => {
  const envelope = { clientCommandId: "v2:command", fingerprint: "a".repeat(64) };
  const body = {
    commandOutcomes: [{
      clientCommandId: envelope.clientCommandId,
      fingerprint: envelope.fingerprint,
      outcome: "accepted",
    }],
    game: { moves: [{ clientCommandId: envelope.clientCommandId }] },
  };
  assert.doesNotThrow(() => assertRecoveredReceipt(body, envelope));
  assert.throws(() => assertRecoveredReceipt({ ...body, game: { moves: [] } }, envelope));
  assert.throws(() => assertRecoveredReceipt({
    ...body,
    commandOutcomes: [{ ...body.commandOutcomes[0], fingerprint: "b".repeat(64) }],
  }, envelope));
});

const canaryOptions = (fetcher) => ({
  origin: "https://righelt.pages.dev",
  username: "canary",
  password: "protected",
  accountId,
  expectedDeploySha,
  expectedServerBuild,
  githubRef: "refs/heads/main",
  acknowledgement: "RUN_PRIVATE_CANARY",
  fetcher,
});

function journeyFixture({
  finalClientSha = expectedDeploySha,
  finalServerBuild = expectedServerBuild,
  finalPolicyPatch = {},
  failAtCanaryCreate = false,
} = {}) {
  const action = { type: "move", from: { row: 0, col: 0 }, to: { row: 0, col: 1 } };
  const game = {
    id: "game-canary",
    ownershipMode: "account_v1",
    selfPlayMode: true,
    myRole: "Player 1",
    legalActions: [action],
    gameplayRevision: 0,
    board: { state: { turnIndex: 0, outcome: { status: "ongoing" } } },
    moves: [],
  };
  const calls = [];
  const loggedOut = new Set();
  let loginCount = 0;
  let revoked = false;
  let receipt = null;
  let bootstrapReads = 0;
  let clientReads = 0;
  const api = (body, status = 200, headers = {}, serverBuild = expectedServerBuild) => Response.json(body, {
    status,
    headers: { "X-Righelt-Server-Build": serverBuild, ...headers },
  });
  const fetcher = async (input, init = {}) => {
    const url = new URL(input);
    const path = url.pathname;
    const method = init.method ?? "GET";
    const headers = new Headers(init.headers);
    const cookie = headers.get("Cookie") ?? "";
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({
      path,
      method,
      cookie,
      body,
      authRequest: headers.get("X-Righelt-Auth"),
      authVersion: headers.get("X-Righelt-Auth-Version"),
      sessionContext: headers.get("X-Righelt-Session"),
    });
    if (path === "/main.js") {
      clientReads += 1;
      const sha = clientReads === 1 ? expectedDeploySha : finalClientSha;
      return new Response(`globalThis.__righeltClientBuild = "${sha}"; // RIGHELT_CLIENT_BUILD`);
    }
    if (path === "/api/shell/bootstrap") {
      bootstrapReads += 1;
      return api({
        ok: true,
        phase: "guest_only",
        guestPlayEnabled: true,
        accountPlayEnabled: false,
        accountServicesAvailable: true,
        maintenance: true,
        storageGeneration: "generation",
        ...(bootstrapReads === 2 ? finalPolicyPatch : {}),
      }, 200, {}, bootstrapReads === 2 ? finalServerBuild : expectedServerBuild);
    }
    if (path === "/api/auth/login") {
      loginCount += 1;
      const token = loginCount === 1 ? "a" : loginCount === 2 ? "b" : "c";
      return api({
        ok: true,
        authenticated: true,
        account: { id: accountId },
        contextId: token.repeat(64),
      }, 200, { "Set-Cookie": `righelt_session=${token}; Path=/; Secure; HttpOnly; SameSite=Lax` });
    }
    if (path === "/api/auth/password") {
      revoked = true;
      return api({ ok: true, authenticated: true, account: { id: accountId }, contextId: "d".repeat(64) }, 200, {
        "Set-Cookie": "righelt_session=a2; Path=/; Secure; HttpOnly; SameSite=Lax",
      });
    }
    if (path === "/api/auth/logout") {
      loggedOut.add(cookie);
      return api({ ok: true, authenticated: false });
    }
    if (path === "/api/auth/session") {
      const authenticated = !loggedOut.has(cookie) && !(revoked && cookie.includes("righelt_session=b"));
      return api({ ok: true, authenticated, ...(authenticated ? { account: { id: accountId } } : {}) });
    }
    if (path === "/api/shell/games" && method === "POST" && !headers.has("X-Righelt-Auth"))
      return api({ ok: false, error: "maintenance" }, 503);
    if (path === "/api/shell/games" && method === "POST") {
      if (failAtCanaryCreate) throw Error("injected journey failure");
      return api({ ok: true, game });
    }
    if (path === `/api/shell/games/${game.id}` && method === "GET")
      return api({ ok: true, game: { ...game, myRole: "Player 1" } });
    if (path === `/api/shell/games/${game.id}/apply`) {
      if (revoked && cookie.includes("righelt_session=b"))
        return api({ ok: false, error: "invalid_credentials" }, 401);
      if (!receipt) {
        receipt = {
          clientCommandId: body.clientCommandId,
          fingerprint: body.fingerprint,
          outcome: "accepted",
        };
        game.moves = [{ clientCommandId: body.clientCommandId }];
        game.gameplayRevision = 1;
      }
      return api({
        ok: true,
        accepted: true,
        duplicate: receipt.clientCommandId === body.clientCommandId && game.gameplayRevision === 1,
        commandOutcomes: [receipt],
        game,
      });
    }
    if (path === `/api/shell/games/${game.id}/reconcile`)
      return api({ ok: true, commandOutcomes: [receipt], game });
    throw Error(`Unexpected request: ${method} ${path}`);
  };

  return {
    fetcher,
    calls,
    reads: () => ({ bootstrapReads, clientReads }),
  };
}

test("production canary executes the complete fenced journey and rechecks identities", async () => {
  const fixture = journeyFixture();
  const result = await accountCanary(canaryOptions(fixture.fetcher));
  assert.equal(result.ok, true);
  assert.equal(result.serverBuild, expectedServerBuild);
  assert.deepEqual(fixture.reads(), { bootstrapReads: 2, clientReads: 2 });
  assert(fixture.calls.some((call) => call.path.endsWith("/reconcile")));
  assert(fixture.calls.some((call) => call.path.endsWith("/apply") && call.cookie.includes("righelt_session=b")));
  const accountCreation = fixture.calls.find((call) =>
    call.path === "/api/shell/games" && call.authRequest === "1");
  assert.equal(accountCreation?.authVersion, "3");
  assert.equal(accountCreation?.sessionContext, "a".repeat(64));
  assert(fixture.calls.filter((call) => call.path === "/api/auth/logout").length >= 3);
});

test("production canary rejects final identity and policy drift", async () => {
  for (const [fixture, pattern] of [
    [journeyFixture({ finalClientSha: "1".repeat(40) }), /Public client identity changed/],
    [journeyFixture({ finalServerBuild: "b809af47-2e12-4f35-b256-38f92520ab18" }), /API Worker identity differs/],
    [journeyFixture({ finalPolicyPatch: { maintenance: false } }), /private guest-only canary state/],
    [journeyFixture({ finalPolicyPatch: { storageGeneration: "changed" } }), /Storage generation changed/],
  ]) await assert.rejects(accountCanary(canaryOptions(fixture.fetcher)), pattern);
});

test("production canary logs out every established session after a failure", async () => {
  const fixture = journeyFixture({ failAtCanaryCreate: true });
  await assert.rejects(accountCanary(canaryOptions(fixture.fetcher)), /injected journey failure/);
  const logouts = fixture.calls.filter((call) => call.path === "/api/auth/logout");
  assert(logouts.some((call) => call.cookie.includes("righelt_session=a")));
  assert(logouts.some((call) => call.cookie.includes("righelt_session=b")));
});

