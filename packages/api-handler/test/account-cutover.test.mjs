import assert from "node:assert/strict";
import test from "node:test";
import {
  accountPlayAllowed,
  cutoverPolicy,
  withCutoverPolicy,
  cutoverWritePermit,
  guestPlayAllowed,
  maintenanceAllowed,
  playPolicySnapshot,
} from "../src/account-cutover.ts";
const policy = {
  activated_at: null,
  maintenance: 0,
  canary_account_id: null,
  policy_version: 3,
  phase: "guest_only",
  guest_play_enabled: 1,
  account_play_enabled: 0,
  account_services_available: 0,
  account_launched_at: null,
  guest_disabled_at: null,
};
const env = (row = policy) => ({
  DB: {
    prepare() {
      return { first: async () => row };
    },
  },
});
test("missing, unavailable and malformed policy never select guest authority", async () => {
  for (const DB of [
    {
      prepare() {
        throw Error("no such table: account_cutover");
      },
    },
    env(null).DB,
    env({}).DB,
  ]) {
    await assert.rejects(
      withCutoverPolicy({ DB }),
      (e) => e.code === "temporarily_unavailable",
    );
  }
});
test("guest-only and coexistence retain independent guest and account availability", async () => {
  const guestOnly = await withCutoverPolicy({ ...env(), AUTH_ENABLED: "true" });
  assert.equal(guestOnly.AUTH_REQUIRED, "false");
  assert.deepEqual(playPolicySnapshot(guestOnly), {
    version: 3,
    phase: "guest_only",
    guestPlayEnabled: true,
    accountPlayEnabled: false,
    accountServicesAvailable: false,
    maintenance: false,
  });
  assert.equal(guestPlayAllowed(guestOnly), true);
  assert.equal(accountPlayAllowed(guestOnly, "account"), false);

  const privateCanary = await withCutoverPolicy({
    ...env({...policy,maintenance:1,canary_account_id:'canary',account_play_enabled:1,account_services_available:1}),
    AUTH_ENABLED:'true',
  });
  assert.equal(accountPlayAllowed(privateCanary,'canary'),true);
  assert.equal(accountPlayAllowed(privateCanary,'ordinary'),false);
  assert.equal(guestPlayAllowed(privateCanary),false);

  for (const accountServicesAvailable of [0, 1]) {
    for (const accountRuntimeEnabled of [false, true]) {
      const coexistence = await withCutoverPolicy({
        ...env({
          ...policy,
          phase: "coexistence",
          canary_account_id: "canary",
          account_play_enabled: 1,
          account_services_available: accountServicesAvailable,
          account_launched_at: 1,
        }),
        AUTH_ENABLED: String(accountRuntimeEnabled),
      });
      assert.equal(guestPlayAllowed(coexistence), true);
      assert.equal(
        accountPlayAllowed(coexistence, "account"),
        accountServicesAvailable === 1 && accountRuntimeEnabled,
      );
    }
  }

  await assert.rejects(
    withCutoverPolicy({
      ...env({ ...policy, phase: "account_only", guest_play_enabled: 0, guest_disabled_at: 1 }),
      AUTH_ENABLED: "true",
    }),
    (error) => error.code === "temporarily_unavailable",
  );
});
test("maintenance actor permission never creates a credential bypass", () => {
  const current = {
    ...env(),
    ACCOUNT_POLICY: {
      ...policy,
      phase: "coexistence",
      account_play_enabled: 1,
      account_services_available: 1,
      account_launched_at: 1,
      maintenance: 1,
      canary_account_id: "canary",
    },
    AUTH_ENABLED: "true",
  };
  assert.equal(maintenanceAllowed(current), false);
  assert.equal(maintenanceAllowed(current, "ordinary"), false);
  assert.equal(maintenanceAllowed(current, "canary"), true);
  const statements = [];
  current.DB.prepare = (sql) => ({
    bind(...args) {
      statements.push({ sql, args });
      return this;
    },
  });
  const result = cutoverWritePermit(current, "game", {
    accountId: "canary",
    contextId: "context",
    tokenHash: "hash",
  });
  assert.equal(result.before.length, 1);
  assert.equal(result.after.length, 1);
  assert.match(statements[0].sql, /s\.expires_at>CAST\(unixepoch\('subsec'\)/);
  assert.doesNotMatch(statements[0].sql, /recovery/);
  assert.deepEqual(statements[0].args.slice(1), [
    "game",
    "canary",
    "hash",
    "context",
    "canary",
  ]);
});
