import assert from "node:assert/strict";
import test from "node:test";

import { handleApiRequest } from "../src/index.ts";

const CACHE_NO_STORE = "no-store";

test("guest room exceptions retain error response generation and request evidence",async()=>{
  const env=buildEnv();
  env.STORAGE_GENERATION="current";
  env.CF_VERSION_METADATA={id:"tested-build"};
  env.GAME_ROOMS.get=()=>({fetch(){throw Error("private database details");}});
  const requestId=crypto.randomUUID();
  const response=await handleApiRequest(new Request("https://test/api/shell/games/g/reconcile",{method:"POST",headers:{"content-type":"application/json","X-Righelt-Storage-Generation":"current","X-Righelt-Request-Id":requestId},body:JSON.stringify({protocolVersion:2,identityId:"actor",knownSnapshotEventSeq:0,commands:[]})}),env);
  assert.equal(response.status,503);
  assert.equal(response.headers.get("X-Righelt-Storage-Generation"),"current");
  assert.equal(response.headers.get("X-Righelt-Request-Id"),requestId);
  assert.equal(response.headers.get("X-Righelt-Server-Build"),"tested-build");
  assert.equal(response.headers.get("X-Righelt-Failure-Code"),"temporarily_unavailable");
  assert.equal((await response.json()).error,"temporarily_unavailable");
});

function buildEnv() {
  return {
    DB: {
      prepare() {
        return {
          bind() {
            return this;
          },
          async first() {return {activated_at:null,maintenance:0,canary_account_id:null};},
          async run() {
            return { success: true, meta: { last_row_id: 1 } };
          },
        };
      },
    },
    GAME_ROOMS: {
      idFromName(name) {
        return { name };
      },
      get() {
        return {
          async fetch() {
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: {
                "content-type": "application/json; charset=utf-8",
              },
            });
          },
        };
      },
    },
  };
}

test("deprecated engine playground endpoints return not_found", async () => {
  const env = buildEnv();
  const request = new Request("https://righelt.pages.dev/api/engine/playground/state", { method: "GET" });
  const response = await handleApiRequest(request, env);
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("cache-control"), CACHE_NO_STORE);
  const body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(body.error, "not_found");
});

test("mutable and validation endpoints default to no-store cache policy", async () => {
  const env = buildEnv();
  const requestCases = [
    new Request("https://righelt.pages.dev/api/health", {
      method: "GET",
    }),
    new Request("https://righelt.pages.dev/api/engine/playground/legal", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }),
    new Request("https://righelt.pages.dev/api/commands/validate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }),
    new Request("https://righelt.pages.dev/api/unknown", {
      method: "GET",
    }),
  ];

  for (const request of requestCases) {
    const response = await handleApiRequest(request, env);
    assert.equal(response.headers.get("cache-control"), CACHE_NO_STORE);
  }
});

test("/api/health reports missing GAME_ROOMS binding as unhealthy", async () => {
  const env = buildEnv();
  delete env.GAME_ROOMS;

  const response = await handleApiRequest(
    new Request("https://righelt.pages.dev/api/health", {
      method: "GET",
    }),
    env,
  );

  assert.equal(response.status, 500);
  assert.equal(response.headers.get("cache-control"), CACHE_NO_STORE);
  const body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(body.bindings.gameRooms, false);
});

test("credential outage blocks account entry without changing guest policy", async () => {
  const policy={activated_at:null,maintenance:0,canary_account_id:"canary",policy_version:3,phase:"coexistence",
    guest_play_enabled:1,account_play_enabled:1,account_services_available:0,account_launched_at:1,guest_disabled_at:null};
  const env=buildEnv();
  env.AUTH_ENABLED="true";
  env.DB.prepare=()=>({bind(){return this;},async first(){return policy;},async run(){return {success:true};}});
  for(const route of ["register","login","username","password"]){
    const response=await handleApiRequest(new Request(`https://righelt.pages.dev/api/auth/${route}`,{
      method:"POST",headers:{"content-type":"application/json"},body:"{}",
    }),env);
    assert.equal(response.status,503,route);
    assert.equal(response.headers.get("X-Righelt-Failure-Code"),"account_service_unavailable",route);
    assert.equal((await response.json()).error,"account_service_unavailable",route);
  }
  const bootstrap=await (await handleApiRequest(new Request("https://righelt.pages.dev/api/shell/bootstrap"),env)).json();
  assert.equal(bootstrap.phase,"coexistence");
  assert.equal(bootstrap.guestPlayEnabled,true);
  assert.equal(bootstrap.accountServicesAvailable,false);
});
