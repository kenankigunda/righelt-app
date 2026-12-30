import {COMPUTER_MODELS,COMPUTER_PROFILES,DECEMBER_17_2026_POLICY_HEAD_COMPUTER_MODEL,DEFENSIVE_2026_COMPUTER_MODEL,getComputerModel,computerEffectiveProfile,computerModelSearchPolicy} from '../../../packages/shared-types/src/computer-play.ts';
import {FAST_COMPUTER_RESPONSE_POLICY, DEFENSIVE_COMPUTER_RESPONSE_POLICY, computerSearchDeadline, computerResponseAbortDelay} from '../../../packages/shared-types/src/computer-response.ts';
import * as ort from 'onnxruntime-web/wasm';
import { encodeState, legalActionMap, selectMove, selectFastMove, experimentConfig } from '../../../packages/computer-player/src/index.ts';
import { deterministicStateHash } from '../../../packages/game-engine/src/index.ts';
let session, modelVersion, initializedModelId, busy = false, work = 0, lastProgressAt = 0;
const identityNames = ['gameId', 'gameplayRevision', 'fingerprint', 'generation', 'modelVersion', 'profileVersion', 'seed'];
async function evaluate(encoded) {
  if (!session) throw new Error('Model is not initialized');
  const outputs = await session.run({ state: new ort.Tensor('float32', encoded,
    [1, experimentConfig.inputPlanes, experimentConfig.boardSize, experimentConfig.boardSize]) });
  const policyLogits = outputs.policy.data, value = outputs.value.data[0];
  if (policyLogits.length !== experimentConfig.actionCount || !Number.isFinite(value) || Math.abs(value) > 1 ||
      !Array.from(policyLogits).every(Number.isFinite)) throw new Error('Invalid model output');
  return { policyLogits, value };
}
self.onmessage = async ({ data }) => {
  const { id, type, generation, metadata } = data;
  const send = result => self.postMessage({ id, generation, ...(metadata ? { metadata } : {}), ...result });
  if (busy) { send({ type: 'error', message: 'Worker is already computing' }); return; }
  busy = true;
  try {
    if (!Number.isSafeInteger(id) || !Number.isSafeInteger(generation)) throw new Error('Invalid correlation identity');
    if (type === 'initialize') {
      if (session) throw new Error('Model already initialized for this worker');
      if (data.modelId !== undefined && getComputerModel(data.modelId)?.sha256 !== data.modelVersion) throw Error('Invalid model package identity');
      if (data.runtimeVersion !== ort.env.versions.web) throw new Error('Runtime version mismatch');
      const moduleUrl = URL.createObjectURL(new Blob([data.runtimeMjsBytes], { type: 'text/javascript' }));
      try {
        ort.env.wasm.numThreads = 1; ort.env.wasm.proxy = false;
        ort.env.wasm.wasmPaths = { mjs: moduleUrl };
        ort.env.wasm.wasmBinary = data.runtimeWasmBytes;
        send({ type: 'progress', phase: 'initializing-verified-runtime' });
        session = await ort.InferenceSession.create(data.bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
      } finally { URL.revokeObjectURL(moduleUrl); }
      if (session.inputNames.join(',') !== 'state' || session.outputNames.join(',') !== 'policy,value') throw new Error('Incompatible model interface');
      modelVersion = data.modelVersion;
      initializedModelId = data.modelId;
      send({ type: 'initialized', modelVersion, threads: 1, backend: 'wasm', supportedSearchPolicies: [FAST_COMPUTER_RESPONSE_POLICY, DEFENSIVE_COMPUTER_RESPONSE_POLICY] }); return;
    }
    if (!session || !metadata || identityNames.some(name => metadata[name] === undefined) ||
        metadata.modelVersion !== modelVersion || metadata.generation !== generation) throw new Error('Invalid request identity');
    if (type === 'evaluateBatch') {
      if (!Array.isArray(data.states) || !data.states.length || data.states.length > 32) throw new Error('Invalid evaluation batch');
      const results = [];
      for (const item of data.states) {
        const fingerprint = deterministicStateHash(item.state);
        if (fingerprint !== item.fingerprint) throw new Error('State fingerprint mismatch');
        const result = await evaluate(encodeState(item.state));
        results.push({ id: item.id, fingerprint, policyLogits: Array.from(result.policyLogits), value: result.value,
          legal: [...legalActionMap(item.state).keys()] });
        send({ type: 'progress', phase: 'evaluating', completed: results.length, total: data.states.length });
      }
      send({ type: 'evaluated-batch', results }); return;
    }
    if (type !== 'compute') throw new Error('Invalid worker request');
    if (metadata.fingerprint !== deterministicStateHash(data.state)) throw new Error('State fingerprint mismatch');
    work = 0; lastProgressAt = 0;
    const progress = (phase, extra = {}) => {
      const at = performance.now();
      if (at - lastProgressAt < 150) return;
      lastProgressAt = at; send({ type: 'progress', phase, work, ...extra });
    };
    const defensive = data.searchPolicy === DEFENSIVE_COMPUTER_RESPONSE_POLICY;
    const fast = data.searchPolicy === FAST_COMPUTER_RESPONSE_POLICY || defensive;
    if (defensive && (initializedModelId !== DEFENSIVE_2026_COMPUTER_MODEL.id || modelVersion !== DEFENSIVE_2026_COMPUTER_MODEL.sha256)) throw Error('Model does not admit defensive response policy');
    if (fast && !Object.values(COMPUTER_MODELS).some(model=>model.sha256===modelVersion&&computerModelSearchPolicy(model.id)===FAST_COMPUTER_RESPONSE_POLICY))throw Error('Model does not admit response policy');
    if (data.searchPolicy !== undefined && !fast) throw Error('Invalid response policy');
    // The new immutable alias has two explicit contracts. Normal play cannot
    // omit FAST to bypass its effective profile or shared response clock.
    let effectiveProfile = data.profile;
    if (modelVersion === DECEMBER_17_2026_POLICY_HEAD_COMPUTER_MODEL.sha256) {
      if (data.analysis === true) {
        if (data.searchPolicy !== undefined || data.profileKey !== 'horus') throw Error('Invalid analysis contract');
        effectiveProfile = { ...COMPUTER_PROFILES.horus, temperature: 0, maxValueGap: 0 };
      } else {
        if (!fast) throw Error('Response policy required');
        const packageId = initializedModelId ?? DECEMBER_17_2026_POLICY_HEAD_COMPUTER_MODEL.id;
        if (computerModelSearchPolicy(packageId) !== data.searchPolicy) throw Error('Model response policy mismatch');
        if (!Object.hasOwn(COMPUTER_PROFILES, data.profileKey)) throw Error('Invalid effective profile');
        effectiveProfile = computerEffectiveProfile(packageId, data.profileKey);
      }
      if (['name','version','simulations','temperature','maxValueGap'].some(key => data.profile?.[key] !== effectiveProfile[key]) || metadata.profileVersion !== effectiveProfile.version) throw Error('Effective profile mismatch');
    }

    const limits = fast ? computerSearchDeadline({remainingMilliseconds:data.responseBudget?.remainingMilliseconds, localIndex:data.responseBudget?.localIndex, rush:data.state.continuation?.type==='rush', now:performance.now(), policy:data.searchPolicy, extended:defensive?(data.responseBudget?.extended??false):false}) : null;
    const abort = new AbortController();
    const timer = limits ? setTimeout(()=>abort.abort(), computerResponseAbortDelay(limits.responseDeadline,performance.now())) : null;
    let forwards=0, inferenceMilliseconds=0;
    const measuredEvaluate = async (...args) => {forwards++;const began=performance.now();try{return await evaluate(...args);}finally{inferenceMilliseconds+=performance.now()-began;}};
    let result;
    try { result = await (fast ? selectFastMove : selectMove)({ state: data.state, seed: metadata.seed, simulations: effectiveProfile?.simulations,
      temperature: effectiveProfile?.temperature, maxValueGap: effectiveProfile?.maxValueGap,
      maxNodes: experimentConfig.search.maxNodes,
      ...(limits ? {deadlineMs:limits.searchDeadline, responseDeadlineMs:limits.responseDeadline, signal:abort.signal, decisionCache:false, ...(defensive?{defensive:true,defensiveContinuation:data.defensiveContinuation}:{})} : {}),
      observeEngine: event => { if (event.type === 'expansion' || event.type === 'candidate-result') { work++; progress('checking'); } },
      onProgress: value => { work++; progress(value.phase, { completed: value.simulations, total: value.total, nodes: value.nodes }); } }, measuredEvaluate); }
    finally { if(timer!==null)clearTimeout(timer); }
    if (limits && performance.now()>=limits.responseDeadline) throw Error('computer_response_budget');
    result={...result,effectiveProfile:{key:data.profileKey??null,simulations:effectiveProfile?.simulations??null,temperature:effectiveProfile?.temperature??null,maxValueGap:effectiveProfile?.maxValueGap??null},inferenceCalls:forwards,inferenceMilliseconds,...(limits?{responseBudget:{...data.responseBudget,searchAllowanceMilliseconds:limits.searchDeadline-(limits.responseDeadline-data.responseBudget.remainingMilliseconds)}}:{})};
    const nextState = result.status === 'ready' ? result.nextState : null;
    send({ type: 'computed', result, nextState });
  } catch (error) { send({ type: 'error', message: error.message }); }
  finally { busy = false; }
};
