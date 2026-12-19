import test from "node:test";
import assert from "node:assert/strict";
import { verifyFinalWorkerIdentity } from "./final-worker-identity.mjs";

const accountId = "11111111111111111111111111111111";
const expectedCommit = "514bd1a007687379888d2a8d2cc0cc403d7e0252";
const activeId = "edb08bc4-d98d-42a4-a971-d64aad4f042b";
const uploadedId = "0b763ecc-e74e-45a7-91ac-3e720b145a71";
const deploymentId = "10000000-2000-3000-4000-500000000000";
const token = "CREDENTIAL-MUST-NOT-BE-IN-RECEIPTS";
const base = `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/righelt-api`;
const stamp = "2026-12-19T09:20:00.000Z";

function deployment(versionId = activeId) {
  return { deployments: [{ id: deploymentId, created_on: "2026-12-19T08:57:49.000Z", strategy: "percentage", versions: [{ version_id: versionId, percentage: 100 }] }] };
}

function version(id, tag) {
  return {
    id,
    annotations: tag ? { "workers/tag": tag } : {},
    metadata: { author_email: token },
    resources: {
      script: { etag: "same-provider-content-etag" },
      script_runtime: { compatibility_date: "2026-02-19", compatibility_flags: ["nodejs_compat"], usage_model: "standard", limits: { cpu_ms: 30000 } },
      bindings: [{ type: "secret_text", name: "UNRELATED_SECRET", text: token }],
    },
  };
}

function harness({ active = version(activeId), reference = version(uploadedId, expectedCommit), listed, deployments = [deployment(), deployment()], denied = false } = {}) {
  const calls = [];
  return {
    calls,
    run(options = {}) {
      return verifyFinalWorkerIdentity({ token, accountId, expectedCommit, referenceVersionId: uploadedId, now: () => stamp, ...options, fetcher: async (url, init) => {
        calls.push({ url, init });
        assert.equal(init.method, "GET");
        assert.equal(init.redirect, "error");
        assert.equal(init.headers.authorization, `Bearer ${token}`);
        assert.equal(init.body, undefined);
        assert.ok(init.signal instanceof AbortSignal);
        let result;
        if (url === `${base}/deployments`) result = deployments.shift();
        else if (url === `${base}/versions/${activeId}`) result = active;
        else if (url === `${base}/versions/${uploadedId}`) result = reference;
        else if (url === `${base}/versions?deployable=true`) result = listed ?? { items: [reference] };
        else assert.fail(`Unexpected endpoint: ${url}`);
        if (denied) return Response.json({ success: false, errors: [{ message: token }] }, { status: 403 });
        return Response.json({ success: true, result });
      } });
    },
  };
}

test("post-secret version is bound to the independently tagged upload, not the stale upload ID", async () => {
  const h = harness();
  const receipt = await h.run();
  assert.equal(receipt.verified, true);
  assert.equal(receipt.deployment.id, deploymentId);
  assert.equal(receipt.deployment.versionId, activeId);
  assert.equal(receipt.deployment.percentage, 100);
  assert.equal(receipt.activeVersion.id, activeId);
  assert.notEqual(receipt.activeVersion.id, uploadedId);
  assert.equal(receipt.taggedReleaseVersion.id, uploadedId);
  assert.equal(receipt.taggedReleaseVersion.releaseTag, expectedCommit);
  assert.equal(receipt.activeVersion.releaseTag, null);
  assert.equal(receipt.provenance, "tagged-version-identical-script-and-runtime");
  assert.equal(receipt.expectedCommit, expectedCommit);
  assert.equal(receipt.verifiedAt, stamp);
  assert.deepEqual(h.calls.map(({ url }) => url), [`${base}/deployments`, `${base}/versions/${activeId}`, `${base}/versions/${uploadedId}`, `${base}/deployments`]);
  assert.equal(JSON.stringify(receipt).includes(token), false);
  assert.equal(JSON.stringify(receipt).includes("bindings"), false);
  assert.equal(JSON.stringify(receipt).includes("author_email"), false);
});

test("active release tag can prove a deployment without a settings mutation", async () => {
  const h = harness({ active: version(activeId, expectedCommit) });
  const receipt = await h.run();
  assert.equal(receipt.provenance, "active-version-release-tag");
  assert.equal(receipt.taggedReleaseVersion.id, activeId);
  assert.equal(h.calls.length, 3);
});

test("the provider's first deployment is active; timestamps never select a convenient version", async () => {
  const providerResult = deployment();
  const laterTimestamp = deployment(uploadedId).deployments[0];
  laterTimestamp.id = "20000000-2000-3000-4000-500000000000";
  laterTimestamp.created_on = "2026-12-19T09:30:00.000Z";
  providerResult.deployments.push(laterTimestamp);
  const h = harness({ active: version(activeId, expectedCommit), deployments: [providerResult, structuredClone(providerResult)] });
  const receipt = await h.run();
  assert.equal(receipt.deployment.versionId, activeId);
  assert.equal(receipt.deployment.id, deploymentId);
  assert.equal(h.calls.length, 3);
});

test("future deployments can discover one tagged release upload from provider metadata", async () => {
  const h = harness();
  const receipt = await h.run({ referenceVersionId: undefined });
  assert.equal(receipt.taggedReleaseVersion.id, uploadedId);
  assert.equal(h.calls[2].url, `${base}/versions?deployable=true`);
});

test("runtime object key order does not create a false mismatch", async () => {
  const reference = version(uploadedId, expectedCommit);
  reference.resources.script_runtime = { limits: { cpu_ms: 30000 }, usage_model: "standard", compatibility_flags: ["nodejs_compat"], compatibility_date: "2026-02-19" };
  assert.equal((await harness({ reference }).run()).verified, true);
});

test("documented empty flag defaults and flag order compare by effective runtime", async () => {
  const active = version(activeId), reference = version(uploadedId, expectedCommit);
  active.resources.script_runtime.compatibility_flags = [];
  delete reference.resources.script_runtime.compatibility_flags;
  assert.equal((await harness({ active, reference }).run()).verified, true);
  active.resources.script_runtime.compatibility_flags = ["nodejs_compat", "another_flag"];
  reference.resources.script_runtime.compatibility_flags = ["another_flag", "nodejs_compat"];
  assert.equal((await harness({ active, reference }).run()).verified, true);
});

test("split traffic fails even when one listed version has the expected tag", async () => {
  const split = deployment();
  split.deployments[0].versions = [{ version_id: activeId, percentage: 99 }, { version_id: uploadedId, percentage: 1 }];
  const h = harness({ deployments: [split] });
  await assert.rejects(h.run(), /one version at 100 percent/);
  assert.equal(h.calls.length, 1);
});

test("provider response must name the requested worker version", async () => {
  await assert.rejects(harness({ active: version(uploadedId, expectedCommit) }).run(), /identity differs/);
});

test("conflicting active or reference release tags cannot be overridden by matching code", async () => {
  const otherCommit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  await assert.rejects(harness({ active: version(activeId, otherCommit) }).run(), /different release/);
  await assert.rejects(harness({ reference: version(uploadedId, otherCommit) }).run(), /not tagged for the released commit/);
});

test("malformed release tags are rejected without printing their content", async () => {
  await assert.rejects(harness({ active: version(activeId, token) }).run(), (error) => error.message === "Provider version tag is malformed" && !String(error).includes(token));
});

test("missing or changed code and runtime identities reject the secret-update fallback", async () => {
  for (const mutate of [
    (v) => { v.resources.script.etag = "different-content"; },
    (v) => { v.resources.script.etag = ""; },
    (v) => { delete v.resources.script_runtime; },
    (v) => { v.resources.script_runtime.compatibility_date = "2026-02-20"; },
    (v) => { v.resources.script_runtime.compatibility_flags = []; },
    (v) => { v.resources.script_runtime.limits.cpu_ms = 1; },
  ]) {
    const active = version(activeId);
    mutate(active);
    await assert.rejects(harness({ active }).run(), /identity is missing|differs from/);
  }
});

test("a concurrent provider deployment cannot be mistaken for a stable final receipt", async () => {
  const newer = deployment();
  newer.deployments[0].id = "20000000-2000-3000-4000-500000000000";
  await assert.rejects(harness({ deployments: [deployment(), newer] }).run(), /changed during/);
});

test("missing and ambiguous tagged uploads fail closed", async () => {
  for (const items of [[], [version(uploadedId, expectedCommit), version("30000000-2000-3000-4000-500000000000", expectedCommit)]])
    await assert.rejects(harness({ listed: { items } }).run({ referenceVersionId: undefined }), /unique tagged release/);
});

test("rejected provider responses and transport exceptions never disclose credentials or response text", async () => {
  await assert.rejects(harness({ denied: true }).run(), (error) => error.message === "Cloudflare provider metadata read was rejected" && !String(error).includes(token));
  await assert.rejects(verifyFinalWorkerIdentity({ token, accountId, expectedCommit, fetcher: async () => { throw Error(token); } }), (error) => error.message === "Cloudflare provider metadata read failed" && !String(error).includes(token));
});

test("configuration is validated before any provider request", async () => {
  let called = false;
  const fetcher = async () => { called = true; assert.fail("Network should not be called"); };
  for (const options of [{ expectedCommit: "main" }, { accountId: "wrong/account" }, { referenceVersionId: "../../settings" }, { token: "" }])
    await assert.rejects(verifyFinalWorkerIdentity({ token, accountId, expectedCommit, fetcher, ...options }));
  assert.equal(called, false);
});
