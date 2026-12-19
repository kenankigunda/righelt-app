import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Read-only provider proof, deliberately independent of the served version header.
// Cloudflare documents result.deployments[0] as the latest actively serving deployment.
// https://developers.cloudflare.com/api/workers/deployments/methods/list/
const WORKER_NAME = "righelt-api";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const COMMIT = /^[a-f0-9]{40}$/;

function requireValue(condition, message) {
  if (!condition) throw Error(message);
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}

function activeDeployment(result) {
  const deployment = result?.deployments?.[0];
  requireValue(UUID.test(deployment?.id ?? ""), "Provider active deployment is missing or malformed");
  requireValue(typeof deployment.created_on === "string" && Number.isFinite(Date.parse(deployment.created_on)), "Provider deployment timestamp is missing");
  requireValue(deployment.strategy === "percentage" && Array.isArray(deployment.versions) && deployment.versions.length === 1 && deployment.versions[0].percentage === 100 && UUID.test(deployment.versions[0].version_id ?? ""), "Provider deployment must serve one version at 100 percent");
  return {
    id: deployment.id,
    createdOn: deployment.created_on,
    versionId: deployment.versions[0].version_id,
    percentage: 100,
  };
}

function versionIdentity(result, expectedId) {
  requireValue(result?.id === expectedId, "Provider version response identity differs from requested version");
  const etag = result.resources?.script?.etag;
  const sourceRuntime = result.resources?.script_runtime;
  const tag = result.annotations?.["workers/tag"];
  requireValue(typeof etag === "string" && etag.trim().length > 0 && etag.length <= 256 && !/[\x00-\x1f\x7f]/.test(etag), "Provider script content identity is missing or malformed");
  requireValue(sourceRuntime && /^\d{4}-\d{2}-\d{2}$/.test(sourceRuntime.compatibility_date ?? "") && (sourceRuntime.compatibility_flags === undefined || (Array.isArray(sourceRuntime.compatibility_flags) && sourceRuntime.compatibility_flags.every((flag) => typeof flag === "string"))), "Provider script runtime identity is missing or malformed");
  // The API defines omitted flags as []; order does not change their meaning.
  const runtime = { ...sourceRuntime, compatibility_flags: [...(sourceRuntime.compatibility_flags ?? [])].sort() };
  requireValue(tag === undefined || tag === "" || (typeof tag === "string" && COMMIT.test(tag)), "Provider version tag is malformed");
  return {
    id: expectedId,
    releaseTag: tag || null,
    scriptEtag: etag,
    runtime,
    runtimeSha256: createHash("sha256").update(canonical(runtime)).digest("hex"),
  };
}

function publicVersion(version) {
  return {
    id: version.id,
    releaseTag: version.releaseTag,
    scriptEtag: version.scriptEtag,
    runtimeSha256: version.runtimeSha256,
    compatibilityDate: version.runtime.compatibility_date,
    compatibilityFlags: version.runtime.compatibility_flags ?? [],
  };
}

export async function verifyFinalWorkerIdentity({ token, accountId, expectedCommit, referenceVersionId, fetcher = fetch, now = () => new Date().toISOString() }) {
  requireValue(typeof token === "string" && token.length > 0 && /^[a-f0-9]{32}$/.test(accountId ?? ""), "Missing Cloudflare provider configuration");
  requireValue(COMMIT.test(expectedCommit ?? ""), "Expected released commit must be a full lowercase commit SHA");
  requireValue(!referenceVersionId || UUID.test(referenceVersionId), "Reference version must be a provider version ID");
  const basePath = `/accounts/${accountId}/workers/scripts/${WORKER_NAME}`;
  const reads = [];
  async function read(suffix) {
    // No configurable API origin: the app's CLOUDFLARE_API_BASE_URL is unrelated.
    const path = `${basePath}${suffix}`;
    const readReceipt = { method: "GET", path, requestedAt: now() };
    reads.push(readReceipt);
    let response, body;
    try {
      response = await fetcher(`https://api.cloudflare.com/client/v4${path}`, {
        method: "GET",
        redirect: "error",
        headers: { authorization: `Bearer ${token}`, accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
      body = await response.json();
      readReceipt.completedAt = now();
    } catch {
      throw Error("Cloudflare provider metadata read failed");
    }
    // Never include a provider body, credential, exception or author email in output.
    requireValue(response.ok && body?.success === true && body.result, "Cloudflare provider metadata read was rejected");
    return body.result;
  }

  const active = activeDeployment(await read("/deployments"));
  const current = versionIdentity(await read(`/versions/${active.versionId}`), active.versionId);
  requireValue(!current.releaseTag || current.releaseTag === expectedCommit, "Active provider version is tagged for a different release");
  let reference = current;
  let provenance = "active-version-release-tag";
  if (current.releaseTag !== expectedCommit) {
    if (!referenceVersionId) {
      const list = await read("/versions?deployable=true");
      requireValue(Array.isArray(list?.items), "Provider version list is missing or malformed");
      const tagged = list.items.filter((item) => UUID.test(item?.id ?? "") && item.annotations?.["workers/tag"] === expectedCommit);
      requireValue(tagged.length === 1, "A unique tagged release version is required");
      referenceVersionId = tagged[0].id;
    }
    reference = versionIdentity(await read(`/versions/${referenceVersionId}`), referenceVersionId);
    requireValue(reference.releaseTag === expectedCommit, "Reference provider version is not tagged for the released commit");
    requireValue(current.scriptEtag === reference.scriptEtag && canonical(current.runtime) === canonical(reference.runtime), "Active provider code or runtime differs from the tagged release version");
    provenance = "tagged-version-identical-script-and-runtime";
  }
  const confirmed = activeDeployment(await read("/deployments"));
  requireValue(canonical(active) === canonical(confirmed), "Provider deployment changed during identity verification");
  return {
    schemaVersion: 1,
    verified: true,
    verifiedAt: now(),
    accountId,
    workerName: WORKER_NAME,
    expectedCommit,
    provenance,
    deployment: active,
    activeVersion: publicVersion(current),
    taggedReleaseVersion: publicVersion(reference),
    reads,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const receipt = await verifyFinalWorkerIdentity({
      token: process.env.CLOUDFLARE_API_TOKEN,
      accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
      expectedCommit: process.env.RELEASE_COMMIT,
      referenceVersionId: process.env.RELEASE_UPLOAD_VERSION || undefined,
    });
    const output = "artifacts/final-worker-identity/receipt.json";
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, `${JSON.stringify(receipt, null, 2)}\n`);
    console.log(JSON.stringify(receipt));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
