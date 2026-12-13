import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { readEmbeddedClientBuild } from "./client-build-identity.mjs";
import {
  AUTH_PROTOCOL_HEADER,
  AUTH_PROTOCOL_VERSION,
  AUTH_REQUEST_HEADER,
  SESSION_CONTEXT_HEADER,
} from "../packages/shared-types/src/auth-policy.js";
import {
  ACTION_CONTRACT_VERSION,
  commandFingerprint,
} from "../apps/web/generated/packages/shared-types/src/sync-protocol.js";

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const SHA = /^[a-f0-9]{40}$/i;

export function validateCanaryConfig({
  origin,
  username,
  password,
  accountId,
  expectedDeploySha,
  expectedServerBuild,
  githubRef,
  acknowledgement,
}) {
  const base = new URL(origin);
  if (base.protocol !== "https:" || base.pathname !== "/" || base.username || base.password)
    throw Error("Canary requires an HTTPS site origin");
  if (!username || !password) throw Error("Protected canary credentials required");
  if (!UUID.test(accountId ?? "")) throw Error("Immutable canary account ID required");
  if (!SHA.test(expectedDeploySha ?? "")) throw Error("Exact deployed commit SHA required");
  if (!UUID.test(expectedServerBuild ?? "")) throw Error("Exact API Worker build required");
  if (githubRef !== "refs/heads/main") throw Error("Production canary must run from main");
  if (acknowledgement !== "RUN_PRIVATE_CANARY") throw Error("Private canary acknowledgement required");
  return base;
}

export function assertPrivateCanaryBootstrap(bootstrap) {
  if (
    bootstrap?.phase !== "guest_only" ||
    bootstrap?.guestPlayEnabled !== true ||
    bootstrap?.accountPlayEnabled !== false ||
    bootstrap?.accountServicesAvailable !== true ||
    bootstrap?.maintenance !== true ||
    !bootstrap?.storageGeneration
  ) throw Error("Production is not in the private guest-only canary state");
  return bootstrap.storageGeneration;
}

export function assertRecoveredReceipt(body, envelope) {
  const receipt = body?.commandOutcomes?.find(
    (entry) => entry.clientCommandId === envelope.clientCommandId,
  );
  const retained = body?.game?.moves?.filter(
    (move) => move.clientCommandId === envelope.clientCommandId,
  );
  if (
    receipt?.outcome !== "accepted" ||
    receipt?.fingerprint !== envelope.fingerprint ||
    retained?.length !== 1
  ) throw Error("Exact durable receipt recovery failed");
}

const readJson = async (response) => {
  try { return await response.json(); } catch { return null; }
};

const requireOk = (result, label) => {
  if (result.status !== 200 || result.data?.ok === false) {
    const code = typeof result.data?.error === "string" ? result.data.error : "unknown_error";
    throw Error(`${label} failed (${result.status}, ${code})`);
  }
  return result.data;
};

const assertServerBuild = (response, expectedServerBuild) => {
  if (response.headers.get("X-Righelt-Server-Build") !== expectedServerBuild)
    throw Error("API Worker identity differs from the approved deployment");
};

const browser = ({ base, generation, expectedServerBuild, fetcher }) => {
  const cookies = new Map();
  let context = "";
  const update = (response, data) => {
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const index = pair.indexOf("=");
      if (index > 0) cookies.set(pair.slice(0, index), pair.slice(index + 1));
    }
    if (typeof data?.contextId === "string") context = data.contextId;
  };
  return {
    get context() { return context; },
    async call(route, body, { discardBody = false } = {}) {
      const response = await fetcher(new URL(route, base), {
        method: body === undefined ? "GET" : "POST",
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
        headers: {
          Origin: base.origin,
          "Content-Type": "application/json",
          [AUTH_REQUEST_HEADER]: "1",
          [AUTH_PROTOCOL_HEADER]: String(AUTH_PROTOCOL_VERSION),
          "X-Righelt-Storage-Generation": generation,
          [SESSION_CONTEXT_HEADER]: context,
          Cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join("; "),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      assertServerBuild(response, expectedServerBuild);
      if (discardBody) {
        update(response, null);
        await response.body?.cancel().catch(() => {});
        return { status: response.status, data: null };
      }
      const data = await readJson(response);
      update(response, data);
      return { status: response.status, data };
    },
  };
};

export async function accountCanary({
  origin,
  username,
  password,
  accountId,
  expectedDeploySha,
  expectedServerBuild,
  githubRef,
  acknowledgement,
  fetcher = fetch,
}) {
  const base = validateCanaryConfig({
    origin,
    username,
    password,
    accountId,
    expectedDeploySha,
    expectedServerBuild,
    githubRef,
    acknowledgement,
  });
  const clientResponse = await fetcher(new URL("/main.js", base), {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  if (!clientResponse.ok || readEmbeddedClientBuild(await clientResponse.text()) !== expectedDeploySha)
    throw Error("Public client identity differs from the approved deployment");

  const bootstrapResponse = await fetcher(new URL("/api/shell/bootstrap", base), {
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
    headers: { Origin: base.origin },
  });
  if (bootstrapResponse.status !== 200) throw Error(`Bootstrap failed (${bootstrapResponse.status})`);
  assertServerBuild(bootstrapResponse, expectedServerBuild);
  const generation = assertPrivateCanaryBootstrap(await readJson(bootstrapResponse));
  const a = browser({ base, generation, expectedServerBuild, fetcher });
  const b = browser({ base, generation, expectedServerBuild, fetcher });
  let c = null;

  try {

  const loginA = requireOk(await a.call("/api/auth/login", { username, password }), "Canary login");
  const loginB = requireOk(await b.call("/api/auth/login", { username, password }), "Second-browser login");
  if (
    !loginA.authenticated || loginA.account?.id !== accountId ||
    !loginB.authenticated || loginB.account?.id !== accountId
  ) throw Error("Protected credentials do not identify the configured canary");

  const guestId = `game-${randomUUID().replaceAll("-", "")}`;
  const guestResponse = await fetcher(new URL("/api/shell/games", base), {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
    headers: {
      Origin: base.origin,
      "Content-Type": "application/json",
      "X-Righelt-Storage-Generation": generation,
    },
    body: JSON.stringify({
      gameId: guestId,
      identityId: `prelaunch-guest-${randomUUID()}`,
      selfPlayMode: true,
      protocolVersion: 2,
    }),
  });
  assertServerBuild(guestResponse, expectedServerBuild);
  if (guestResponse.status !== 503 || (await readJson(guestResponse))?.game)
    throw Error("Guest write was not paused during private canary maintenance");

  const created = requireOk(
    await a.call("/api/shell/games", { selfPlayMode: true }),
    "Canary game creation",
  ).game;
  if (created?.ownershipMode !== "account_v1" || !created.selfPlayMode)
    throw Error("Canary game ownership mismatch");
  const resumed = requireOk(
    await b.call(`/api/shell/games/${encodeURIComponent(created.id)}`),
    "Cross-device game read",
  ).game;
  if (resumed?.id !== created.id || !["Player 1", "Player 2"].includes(resumed.myRole))
    throw Error("Cross-device seat continuity failed");

  const action = created.legalActions?.find((value) => value?.from && value?.to)
    ?? created.legalActions?.[0];
  if (!action) throw Error("Canary game has no legal action");
  const envelope = {
    protocolVersion: 2,
    actionContractVersion: ACTION_CONTRACT_VERSION,
    gameId: created.id,
    identityId: accountId,
    authContextId: a.context,
    clientCommandId: `v2:${randomUUID()}`,
    kind: "action",
    payload: { action, notation: "Production canary" },
    expectedState: created.board.state,
    expectedGameplayRevision: created.gameplayRevision,
  };
  envelope.fingerprint = await commandFingerprint(envelope);

  const lost = await a.call(
    `/api/shell/games/${encodeURIComponent(created.id)}/apply`,
    envelope,
    { discardBody: true },
  );
  if (lost.status !== 200) throw Error(`Lost-response commit request failed (${lost.status})`);
  const reconciled = requireOk(
    await b.call(`/api/shell/games/${encodeURIComponent(created.id)}/reconcile`, {
      protocolVersion: 2,
      identityId: accountId,
      knownSnapshotEventSeq: 0,
      commands: [envelope],
    }),
    "Durable receipt recovery",
  );
  assertRecoveredReceipt(reconciled, envelope);

  const replay = requireOk(
    await a.call(`/api/shell/games/${encodeURIComponent(created.id)}/apply`, envelope),
    "Idempotent replay",
  );
  if (replay.accepted !== true || replay.duplicate !== true)
    throw Error("Idempotent replay did not return the retained receipt");
  assertRecoveredReceipt(replay, envelope);

  const current = replay.game;
  const staleAction = current.legalActions?.find((value) => value?.from && value?.to)
    ?? current.legalActions?.[0]
    ?? action;
  const stale = {
    protocolVersion: 2,
    actionContractVersion: ACTION_CONTRACT_VERSION,
    gameId: current.id,
    identityId: accountId,
    authContextId: b.context,
    clientCommandId: `v2:${randomUUID()}`,
    kind: "action",
    payload: { action: staleAction, notation: "Revoked canary command" },
    expectedState: current.board.state,
    expectedGameplayRevision: current.gameplayRevision,
  };
  stale.fingerprint = await commandFingerprint(stale);

  requireOk(await a.call("/api/auth/password", { newPassword: password }), "Session revocation");
  const revoked = requireOk(await b.call("/api/auth/session"), "Revoked session read");
  if (revoked.authenticated) throw Error("Prior browser session survived password change");
  const staleReplay = await b.call(`/api/shell/games/${encodeURIComponent(current.id)}/apply`, stale);
  if (staleReplay.status === 200 && staleReplay.data?.accepted === true)
    throw Error("A stale command replay survived session revocation");
  const retained = requireOk(
    await a.call(`/api/shell/games/${encodeURIComponent(current.id)}`),
    "Post-revocation read",
  ).game;
  if (
    retained.moves?.filter((move) => move.clientCommandId === envelope.clientCommandId).length !== 1 ||
    retained.moves?.some((move) => move.clientCommandId === stale.clientCommandId)
  ) throw Error("Revocation changed retained gameplay history");

  requireOk(await a.call("/api/auth/logout", {}), "Logout");
  if (requireOk(await a.call("/api/auth/session"), "Logged-out session read").authenticated)
    throw Error("Logout failed");
  c = browser({ base, generation, expectedServerBuild, fetcher });
  const relogin = requireOk(await c.call("/api/auth/login", { username, password }), "Post-revocation login");
  if (!relogin.authenticated || relogin.account?.id !== accountId)
    throw Error("Canary credential continuity failed after revocation");
  requireOk(await c.call("/api/auth/logout", {}), "Final logout");

  const finalClientResponse = await fetcher(new URL("/main.js", base), {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  if (!finalClientResponse.ok || readEmbeddedClientBuild(await finalClientResponse.text()) !== expectedDeploySha)
    throw Error("Public client identity changed during the canary");
  const finalBootstrapResponse = await fetcher(new URL("/api/shell/bootstrap", base), {
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
    headers: { Origin: base.origin },
  });
  if (finalBootstrapResponse.status !== 200)
    throw Error(`Final bootstrap failed (${finalBootstrapResponse.status})`);
  assertServerBuild(finalBootstrapResponse, expectedServerBuild);
  if (assertPrivateCanaryBootstrap(await readJson(finalBootstrapResponse)) !== generation)
    throw Error("Storage generation changed during the canary");

  return {
    ok: true,
    deployedCommit: expectedDeploySha,
    serverBuild: expectedServerBuild,
    checks: [
      "private guest-only maintenance policy",
      "guest write paused",
      "account self-play ownership",
      "cross-device continuity",
      "lost-response exact receipt recovery",
      "idempotent replay",
      "session revocation",
      "no stale replay",
      "logout and credential continuity",
      "unchanged client, server, policy, and storage generation",
    ],
  };
  } finally {
    for (const client of [a, b, c]) {
      try { await client?.call("/api/auth/logout", {}); } catch {}
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(await accountCanary({
      origin: process.env.RIGHELT_SITE_ORIGIN,
      username: process.env.ACCOUNT_SMOKE_USERNAME,
      password: process.env.ACCOUNT_SMOKE_PASSWORD,
      accountId: process.env.ACCOUNT_CANARY_ID,
      expectedDeploySha: process.env.RIGHELT_EXPECTED_DEPLOY_SHA,
      expectedServerBuild: process.env.RIGHELT_EXPECTED_SERVER_BUILD,
      githubRef: process.env.GITHUB_REF,
      acknowledgement: process.env.RIGHELT_CANARY_ACKNOWLEDGEMENT,
    })));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Canary failed");
    process.exitCode = 1;
  }
}
