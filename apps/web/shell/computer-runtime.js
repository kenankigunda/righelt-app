import {FAST_COMPUTER_RESPONSE_POLICY, DEFENSIVE_COMPUTER_RESPONSE_POLICY, DEFENSIVE_RESPONSE_MAX_ACTIONS, DEFENSIVE_SEARCH_SCOPE_VERSION, COMPUTER_RESPONSE_LIMITS, computerResponseMaximum} from '../generated/packages/shared-types/src/computer-response.js';
import { COMPUTER_LIMITS, COMPUTER_TIMING, COMPUTER_PROFILES, computerEffectiveProfile, getComputerModel, computerModelSearchPolicy } from '../generated/packages/shared-types/src/computer-play.js';
import { deterministicStateHash, physicalStateHash } from '../generated/packages/game-engine/src/hash.js';
import { fetchVerifiedAsset, sha256 } from './verified-assets.js';
import { fetchComputerResource, computerNetworkError } from './computer-recovery.js';

export const TRAINED_COMPUTER_PLAY = 'enabled';

const CACHE_PREFIX = 'righelt-computer-model-';
export async function loadComputerModel(model, { signal, onProgress, cacheStorage = globalThis.caches, fetchImpl = globalThis.fetch } = {}) {
  let cache;
  try { cache = await cacheStorage?.open(CACHE_PREFIX + model.id); } catch { /* Verified memory-only operation remains available. */ }
  const key = new URL(model.url, globalThis.location?.href ?? 'http://localhost').href;
  try {
    const cached = await cache?.match(key);
    if (cached) {
      const bytes = new Uint8Array(await cached.arrayBuffer());
      if (bytes.length === model.bytes && await sha256(bytes) === model.sha256) return { bytes, cached: true };
      await cache.delete(key);
    }
  } catch { cache = null; }
  const bytes = await fetchVerifiedAsset(key, model, { signal, onProgress, fetchImpl, noProgressMs: COMPUTER_TIMING.stalledAfterMs });
  let saved = false;
  if (cache) {
    try {
      await cache.put(key, new Response(bytes)); saved = true;
      const names = (await cacheStorage.keys()).filter(name => name.startsWith(CACHE_PREFIX) && name !== CACHE_PREFIX + model.id);
      while (names.length >= COMPUTER_LIMITS.cachedModels) await cacheStorage.delete(names.shift());
    } catch { /* Cache availability is diagnostic, never an authority decision. */ }
  }
  return { bytes, cached: saved };
}

/** One real worker per runtime. Cancellation destroys it, including blocked WASM work. */
export class ComputerRuntime {
  constructor({ workerFactory = url => new Worker(url, { type: 'module' }), timers = globalThis, fetchImpl = (...args) => globalThis.fetch(...args), now = () => performance.now() } = {}) {
    Object.assign(this, { workerFactory, timers, fetchImpl, now });
    this.generation = 0; this.requestId = 0; this.worker = null; this.pending = null; this.modelId = null; this.controller = null; this.supportedSearchPolicies = [];
    this.defensePlan = null;
  }
  cancel(reason = 'cancelled', {preserveIdle = false} = {}) {
    if (!(preserveIdle && reason === 'position-or-control-changed')) this.defensePlan = null;
    const keepWorker = preserveIdle && Boolean(this.worker && this.modelId && !this.pending && !this.controller);
    this.generation++;
    this.controller?.abort(reason); this.controller = null;
    if (!keepWorker) {
      this.worker?.terminate(); this.worker = null; this.modelId = null; this.supportedSearchPolicies = [];
      if (this.workerUrl) { URL.revokeObjectURL(this.workerUrl); this.workerUrl = null; }
    }
    const pending = this.pending; this.pending = null;
    if (pending) { this.timers.clearTimeout(pending.timer); pending.reject(new Error(reason)); }
  }
  request(message, onProgress = () => {}, deadlineMs = null) {
    if (!this.worker || this.pending) throw new Error('computer_runtime_busy');
    const generation = this.generation, id = ++this.requestId;
    const metadata = message.metadata ? { ...message.metadata, generation } : undefined;
    const expected = { initialize: 'initialized', compute: 'computed', evaluateBatch: 'evaluated-batch' }[message.type];
    return new Promise((resolve, reject) => {
      const pending = { id, generation, metadata, expected, resolve, reject, onProgress, work: 0, deadlineMs };
      const reset = () => { this.timers.clearTimeout(pending.timer); pending.timer = this.timers.setTimeout(() => this.cancel('no-progress'), COMPUTER_TIMING.stalledAfterMs); };
      pending.reset = reset; reset(); this.pending = pending;
      try { this.worker.postMessage({ ...message, ...(metadata ? { metadata } : {}), generation, id }); }
      catch (error) { this.cancel(error.message); }
    });
  }
  receive(worker, data) {
    const pending = this.pending;
    if (worker !== this.worker || !pending || pending.generation !== this.generation || data.id !== pending.id) return;
    if (data.generation !== pending.generation || JSON.stringify(data.metadata) !== JSON.stringify(pending.metadata)) { this.cancel('stale-result'); return; }
    if (pending.deadlineMs !== null && this.now() >= pending.deadlineMs) { this.cancel('computer_response_budget'); return; }
    if (data.type === 'progress') {
      // A phase label or repeated heartbeat cannot indefinitely keep stalled work alive.
      const work = data.work ?? data.completed;
      if (Number.isFinite(work) && work > pending.work) { pending.work = work; pending.reset(); }
      pending.onProgress(data); return;
    }
    if (data.type === 'error') { this.cancel(data.message || 'worker-error'); return; }
    if (data.type !== pending.expected) { this.cancel('invalid-worker-response'); return; }
    this.timers.clearTimeout(pending.timer); this.pending = null; pending.resolve(data);
  }
  async prepare(modelId, onProgress = () => {}) {
    const requiredPolicy=computerModelSearchPolicy(modelId);
    if (this.modelId === modelId && this.worker) {
      if(requiredPolicy&&!this.supportedSearchPolicies.includes(requiredPolicy))throw Error('runtime-incompatible');
      return;
    }
    this.cancel('preparing');
    const preparingGeneration = this.generation;
    try {
    const descriptor = getComputerModel(modelId);
    if (!descriptor) throw new Error('model-unavailable');
    const generation = this.generation;
    const controller = this.controller = new AbortController();
    let manifest;
    const manifestTimeout = this.timers.setTimeout(() => controller.abort('no-progress'), COMPUTER_TIMING.stalledAfterMs);
    try {
      const response = await fetchComputerResource('/computer/runtime/manifest.json', { fetchImpl: this.fetchImpl, signal: controller.signal, cache: 'no-store' });
      try { manifest = await response.json(); }
      catch (error) { if (error instanceof SyntaxError) throw new Error('runtime-incompatible'); throw computerNetworkError(error, controller.signal); }
    } finally { this.timers.clearTimeout(manifestTimeout); }
    if (manifest.schema !== 1 || !manifest.runtimeVersion || !manifest.assets) throw new Error('runtime-incompatible');
    const asset = async name => {
      const entry = manifest.assets[name];
      if (!entry || !/^\/computer\/runtime\/[a-zA-Z0-9.-]+$/.test(entry.url)) throw new Error('runtime-incompatible');
      return fetchVerifiedAsset(entry.url, entry, { signal: controller.signal, fetchImpl: this.fetchImpl, noProgressMs: COMPUTER_TIMING.stalledAfterMs, onProgress: progress => onProgress({ phase: 'preparing', asset: name, ...progress }) });
    };
    const model = await loadComputerModel(descriptor, { signal: controller.signal, fetchImpl: this.fetchImpl, onProgress: progress => onProgress({ phase: 'preparing', asset: 'model', ...progress }) });
    const [workerBytes, runtimeMjsBytes, runtimeWasmBytes] = await Promise.all([asset('worker'), asset('runtimeMjs'), asset('runtimeWasm')]);
    if (generation !== this.generation || controller.signal.aborted) throw new Error('cancelled');
    this.workerUrl = URL.createObjectURL(new Blob([workerBytes], { type: 'text/javascript' }));
    const worker = this.worker = this.workerFactory(this.workerUrl);
    worker.onmessage = ({ data }) => this.receive(worker, data);
    worker.onerror = worker.onmessageerror = () => { if (this.worker === worker) this.cancel('worker-error'); };
    const initialized=await this.request({ type: 'initialize', bytes: model.bytes, runtimeMjsBytes, runtimeWasmBytes, runtimeVersion: manifest.runtimeVersion, modelVersion: descriptor.sha256, modelId: descriptor.id }, onProgress);
    if(requiredPolicy&&(!Array.isArray(initialized.supportedSearchPolicies)||!initialized.supportedSearchPolicies.includes(requiredPolicy)))throw Error('runtime-incompatible');
    if (generation !== this.generation) throw new Error('cancelled');
    if (this.controller === controller) this.controller = null;
    this.supportedSearchPolicies=Array.isArray(initialized.supportedSearchPolicies)?[...initialized.supportedSearchPolicies]:[];
    this.modelId = modelId; this.cacheAvailable = model.cached;
    } catch (error) { if (this.generation === preparingGeneration) this.cancel(error.message); throw error; }
  }
  async compute({ gameId, gameplayRevision, state, modelId, profile, seed, controlGeneration, analysis = false, responseBudget }, onProgress) {
    const descriptor = getComputerModel(modelId);
    const searchPolicy = analysis ? null : computerModelSearchPolicy(modelId);
    const defensive = searchPolicy === DEFENSIVE_COMPUTER_RESPONSE_POLICY;
    const fast = searchPolicy === FAST_COMPUTER_RESPONSE_POLICY || defensive;
    const extended = defensive && responseBudget?.extended === true;
    const remaining = responseBudget?.remainingMilliseconds ?? COMPUTER_RESPONSE_LIMITS.responseMilliseconds;
    if(fast && ((responseBudget?.extended!==undefined&&typeof responseBudget.extended!=='boolean')||!Number.isFinite(remaining)||remaining<=0||remaining>computerResponseMaximum(searchPolicy,extended)))throw Error('computer_response_budget');
    const deadline = fast ? this.now()+remaining : null;
    const preparation = this.prepare(modelId, onProgress);
    // prepare() synchronously advances the generation when cold. Capture only
    // after invoking it, then reject an obsolete continuation without
    // cancelling a replacement worker or request.
    const generation = this.generation;
    const timer = deadline===null ? null : this.timers.setTimeout(()=>{if(generation===this.generation)this.cancel('computer_response_budget');}, Math.max(1,deadline-this.now()));
    try {
    await preparation;
    if (deadline!==null && this.now()>=deadline)throw Error('computer_response_budget');
    if (generation !== this.generation || this.modelId !== modelId || !this.worker) throw new Error('cancelled');
    if (!COMPUTER_PROFILES[profile]) throw new Error('invalid-profile');
    const settings = { ...computerEffectiveProfile(modelId, analysis ? 'horus' : profile), ...(analysis ? { temperature: 0, maxValueGap: 0 } : {}) };
    const fingerprint = deterministicStateHash(state), defenseFingerprint = defensive ? physicalStateHash(state) : null, planKey = JSON.stringify([gameId,modelId,profile,controlGeneration]);
    const retained = defensive && this.defensePlan?.key === planKey && this.defensePlan.steps[0]?.beforeHash === defenseFingerprint ? this.defensePlan : null;
    if (!retained) this.defensePlan = null;
    const defensiveContinuation = retained ? {originHash:retained.originHash,...retained.steps[0]} : null;
    const response = await this.request({ type: 'compute', state, analysis: analysis === true, profileKey: analysis ? 'horus' : profile, profile: settings, ...(defensiveContinuation?{defensiveContinuation}:{}), ...(fast?{searchPolicy,responseBudget:{remainingMilliseconds:Math.max(0,deadline-this.now()),localIndex:responseBudget?.localIndex??0,...(defensive?{extended}:{})}}:{}), metadata: { gameId, gameplayRevision, fingerprint, modelVersion: getComputerModel(modelId).sha256, profileVersion: settings.version, seed, controlGeneration } }, onProgress, deadline);
    if (defensive && response.result?.status === 'ready') {
      const plan = response.result.defensivePlan;
      if (plan?.originHash === defenseFingerprint && plan.scope?.version === DEFENSIVE_SEARCH_SCOPE_VERSION && plan.scope.defender === state.sideToMove && Array.isArray(plan.steps) && plan.steps.length <= DEFENSIVE_RESPONSE_MAX_ACTIONS && plan.steps.every(step=>/^[a-f0-9]{64}$/.test(step?.beforeHash)&&step.action) && plan.steps[0]?.beforeHash === defenseFingerprint && JSON.stringify(plan.steps[0].action) === JSON.stringify(response.result.action)) {
        this.defensePlan = plan.steps.length > 1 ? {key:planKey,originHash:plan.originHash,steps:structuredClone(plan.steps.slice(1))} : null;
      } else if (retained && JSON.stringify(retained.steps[0].action) === JSON.stringify(response.result.action)) {
        this.defensePlan = retained.steps.length > 1 ? {...retained,steps:retained.steps.slice(1)} : null;
      } else this.defensePlan = null;
    }
    return response;
    } finally { if(timer!==null)this.timers.clearTimeout(timer); }
  }
}
