import test from "node:test";
import assert from "node:assert/strict";
import { handleApiRequest } from "../src/index.ts";
import { createFakeGameRooms } from "./support/fake-game-rooms.mjs";

const env = {
  DB: {
    prepare() {
      return {
        bind() {
          return this;
        },
        async first() { return {
          activated_at:null,maintenance:0,canary_account_id:null,
          policy_version:3,phase:"guest_only",guest_play_enabled:1,
          account_play_enabled:0,account_services_available:0,
          account_launched_at:null,guest_disabled_at:null,
        }; },
        async run() {
          return { success: true, meta: { last_row_id: 1 } };
        },
      };
    },
  },
  GAME_ROOMS: null,
};
env.GAME_ROOMS = createFakeGameRooms(() => env);

test("/api/shell/bootstrap is deterministic and does not cache account cutover policy", async () => {
  const a = await handleApiRequest(new Request("https://example.test/api/shell/bootstrap"), env);
  const b = await handleApiRequest(new Request("https://example.test/api/shell/bootstrap"), env);

  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(a.headers.get("cache-control"), "no-store");

  const bodyA = await a.json();
  const bodyB = await b.json();
  assert.deepEqual(bodyA, bodyB);
  assert.equal(bodyA.app, "righelt-web-shell");
  assert.ok(Array.isArray(bodyA.tutorialSteps));
});

test("bootstrap exposes the versioned guest-only policy without public account entry", async () => {
  const authEnv = { ...env, AUTH_ENABLED: "true", AUTH_TURNSTILE_SITE_KEY: "public-test-key", TURNSTILE_SECRET: "private-test-secret" };
  const response = await handleApiRequest(new Request("https://example.test/api/shell/bootstrap"), authEnv);
  const body = await response.json();
  assert.equal(body.playProtocolVersion, 3);
  assert.equal(body.phase, "guest_only");
  assert.equal(body.guestPlayEnabled, true);
  assert.equal(body.accountPlayEnabled, false);
  assert.equal(body.accountServicesAvailable, false);
  assert.equal(body.maintenance, false);
  assert.equal(body.accountsRequired, false);
  assert.equal(Object.hasOwn(body, "turnstileSiteKey"), false);
  assert.equal(JSON.stringify(body).includes("private-test-secret"), false);
  const disabled = await handleApiRequest(new Request("https://example.test/api/shell/bootstrap"), { ...authEnv, AUTH_ENABLED: "false" });
  assert.equal(Object.hasOwn(await disabled.json(), "turnstileSiteKey"), false);

  const capableClient = await handleApiRequest(new Request("https://example.test/api/shell/bootstrap", {
    headers: { "X-Righelt-Auth": "1", "X-Righelt-Auth-Version": "3" },
  }), authEnv);
  assert.equal(capableClient.status, 200, "public policy discovery must not depend on credential-service availability");
  assert.equal((await capableClient.json()).phase, "guest_only");
});

test("private canary services stay hidden until coexistence is selected", async () => {
  let row = {
    activated_at:null,maintenance:1,canary_account_id:"canary",
    policy_version:3,phase:"guest_only",guest_play_enabled:1,
    account_play_enabled:1,account_services_available:1,
    account_launched_at:null,guest_disabled_at:null,
  };
  const policyEnv = {
    ...env,
    AUTH_ENABLED:"true",
    AUTH_TURNSTILE_SITE_KEY:"public-test-key",
    DB:{prepare(){return {bind(){return this;},async first(){return row;},async run(){return {success:true};}};}},
  };
  const privateBody = await (await handleApiRequest(new Request("https://example.test/api/shell/bootstrap"), policyEnv)).json();
  assert.equal(privateBody.phase,"guest_only");
  assert.equal(privateBody.accountPlayEnabled,false);
  assert.equal(privateBody.accountServicesAvailable,true);
  assert.equal(Object.hasOwn(privateBody,"turnstileSiteKey"),false);

  row={...row,phase:"coexistence",account_launched_at:1};
  const publicBody = await (await handleApiRequest(new Request("https://example.test/api/shell/bootstrap"), policyEnv)).json();
  assert.equal(publicBody.phase,"coexistence");
  assert.equal(publicBody.accountPlayEnabled,true);
  assert.equal(publicBody.turnstileSiteKey,"public-test-key");
  assert.equal(publicBody.accountsRequired,false);
});
