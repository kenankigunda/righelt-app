import { SYNC_TIMING } from './sync-protocol';
import { FAST_COMPUTER_RESPONSE_POLICY, DEFENSIVE_COMPUTER_RESPONSE_POLICY, type ComputerResponsePolicy } from './computer-response';

/** Browser, server and diagnostics share these public behavior contracts. */
export const COMPUTER_TIMING = Object.freeze({ phaseLabelAfterMs: 500, detailAfterMs: 5_000, saveNoticeAfterMs: 10_000, stalledAfterMs: 30_000, renewAfterMs: SYNC_TIMING.heartbeatIntervalMs, leaseMs: SYNC_TIMING.inboundTimeoutMs });
export const COMPUTER_CAPABILITIES = Object.freeze({ resumeHere: 'resume-here-v1' });
export const COMPUTER_LIMITS = Object.freeze({ cachedModels: 2, historyPage: 100, attemptPage: 20, checkpointEvery: 50, noteCharacters: 2000, attemptBytes: 256 * 1024 });
export const COMPUTER_PROFILES = Object.freeze({
  babs: Object.freeze({ name: 'Babs', version: 'experimental-v1', simulations: 8, temperature: 1, maxValueGap: 0.1 }),
  tau: Object.freeze({ name: 'Tau', version: 'experimental-v1', simulations: 32, temperature: 0.5, maxValueGap: 0.05 }),
  horus: Object.freeze({ name: 'Horus', version: 'experimental-v1', simulations: 128, temperature: 0.1, maxValueGap: 0.01 }),
});
export type ComputerProfile = keyof typeof COMPUTER_PROFILES;
const LEGACY_COMPUTER_MODEL = Object.freeze({
  id: 'initial-1554', sha256: '748fcc5e7346900ead62a241002c50ca1012ef8857c73c3eb71e308b955d0490', bytes: 411327,
  checkpoint: '04302e437e01868cc48a237df3c3e8621d84dade628511324b6a3e6e438d6291',
  url: '/computer/models/initial-1554.onnx', experimental: true,
});
export const OCTOBER_2026_COMPUTER_MODEL = Object.freeze({
  id: 'trained-20261029-1086', sha256: 'f5b0f38763f290eaecf7f1958738342bb327f42efe95b5021b1f59b2b78f8a0f', bytes: 322842,
  checkpoint: 'fece7b0b299f3980e257c6c1f29e6f5e5162e32026d73875e78e6c38719c4e44',
  url: '/computer/models/trained-20261029-1086.onnx', experimental: true,
});
export const DECEMBER_13_2026_COMPUTER_MODEL = Object.freeze({
  id: 'trained-20261213-0064', sha256: 'fd388d4adde59542f365a687aa6df65f0fee62b4f5279c426eff3caa6ecb068e', bytes: 322842,
  checkpoint: 'ee30bde54a0ac10b134bc6815157734daac112e82c6a5638cd5c2407b694dc9e',
  url: '/computer/models/trained-20261213-0064.onnx', experimental: true,
});
export const DECEMBER_16_2026_COMPUTER_MODEL = Object.freeze({
  id: 'trained-20261216-0064', sha256: 'dae6ce3e1f4d4629fdf68ea9cd78724bb9d7d2d28be7bccb4763344578f395e0', bytes: 322842,
  checkpoint: '5266b5d4df955868a1e6d057b0dc26083cb1fa8f5ab48f95ac264c47b44c2d64',
  url: '/computer/models/trained-20261216-0064.onnx', experimental: true,
});
// New runtime package identity for the unchanged Candidate C export. The date
// identifies this package, not a new training run or a changed checkpoint.
export const DECEMBER_17_2026_COMPUTER_MODEL = Object.freeze({
  id: 'trained-20261217-2626', sha256: 'c79c65b79f2205e0841104f543a0dcab7c758c33bce2fb6157830d198d94029e', bytes: 322842,
  checkpoint: '4d3bb8747e4470b853d3a1be3553a7ce9e9c927e2187a99973adbaa0ea45a645',
  url: '/computer/models/trained-20261217-2626.onnx', experimental: true,
});
// Policy-head-only C-parent endpoint; this immutable alias also owns Tau effort128.
export const DECEMBER_17_2026_POLICY_HEAD_COMPUTER_MODEL = Object.freeze({
  id: 'trained-20261217-0128', sha256: '8262960156619d68f24517a3671440eb7101681c7a679060a03c1f2d5da8d211', bytes: 322842,
  checkpoint: 'b503122e25051eb8f5f0bdea2422d20dd7f831e7fc60deb7e4bb254acb597962',
  url: '/computer/models/trained-20261217-0128.onnx', experimental: true,
});
// Runtime-only candidate: exactly P's retained weights, a separately pinned policy.
// Registration does not promote it to the production default.
export const DEFENSIVE_2026_COMPUTER_MODEL = Object.freeze({
  ...DECEMBER_17_2026_POLICY_HEAD_COMPUTER_MODEL,
  id: 'defense-20261229-0128',
});
// Parser-compatible mirror of the selected package descriptor. The immutable
// descriptors below own registry identity and policy, including after rollback.
// Regenerate these literal fields from the selected descriptor when promoting.
export const CURRENT_COMPUTER_MODEL = Object.freeze({
  id: 'trained-20261217-0128', sha256: '8262960156619d68f24517a3671440eb7101681c7a679060a03c1f2d5da8d211', bytes: 322842,
  checkpoint: 'b503122e25051eb8f5f0bdea2422d20dd7f831e7fc60deb7e4bb254acb597962',
  url: '/computer/models/trained-20261217-0128.onnx', experimental: true,
});
export const CANDIDATE_A_COMPUTER_MODEL = Object.freeze({
  id: 'candidate-a-20261120-2323', sha256: '1229c22869d8122a5b3b2add4bdd4e0d0e0dcd82df063cf7ff31b20cab179c0e', bytes: 322842,
  checkpoint: 'e4a41c636dfa3a98f0973a5023e0fe5883dfd8d592b0df27be034cd547543af5',
  url: '/computer/models/candidate-a-20261120-2323.onnx', experimental: true,
});
export const CANDIDATE_B_COMPUTER_MODEL = Object.freeze({
  id: 'candidate-b-20261124-1230', sha256: '961e218328cea1b3d347e130e1f99f0e97152935a69190b6a38b26b99f07dd00', bytes: 322842,
  checkpoint: 'c2cdc2ee1c32f066bec627f5a53ec8faea77cdff7bda922a9546321f9abfdb8c',
  url: '/computer/models/candidate-b-20261124-1230.onnx', experimental: true,
});
export const CANDIDATE_C_COMPUTER_MODEL = Object.freeze({
  id: 'candidate-c-20261124-2626', sha256: 'c79c65b79f2205e0841104f543a0dcab7c758c33bce2fb6157830d198d94029e', bytes: 322842,
  checkpoint: '4d3bb8747e4470b853d3a1be3553a7ce9e9c927e2187a99973adbaa0ea45a645',
  url: '/computer/models/candidate-c-20261124-2626.onnx', experimental: true,
});
export const COMPUTER_MODEL_CHOICES = Object.freeze([
  Object.freeze({id: CURRENT_COMPUTER_MODEL.id, label: 'Current opponent'}),
  Object.freeze({id: DECEMBER_16_2026_COMPUTER_MODEL.id, label: 'December 16 opponent'}),
  Object.freeze({id: DECEMBER_13_2026_COMPUTER_MODEL.id, label: 'December 13 opponent'}),
  Object.freeze({id: OCTOBER_2026_COMPUTER_MODEL.id, label: 'Previous opponent'}),
  Object.freeze({id: CANDIDATE_A_COMPUTER_MODEL.id, label: 'Candidate A'}),
  Object.freeze({id: CANDIDATE_B_COMPUTER_MODEL.id, label: 'Candidate B'}),
  Object.freeze({id: CANDIDATE_C_COMPUTER_MODEL.id, label: 'Candidate C'}),
]);
export type ComputerModel = Readonly<{ id: string; sha256: string; bytes: number; checkpoint: string; url: string; experimental: boolean }>;
// This historical HTTP default stays fixed when CURRENT changes in a later release.
const LEGACY_COMPUTER_MODEL_ID = 'initial-1554';
// Registered compatible model identities, including retained packages.
export const COMPUTER_MODELS: Readonly<Record<string, ComputerModel>> = Object.freeze({
  [LEGACY_COMPUTER_MODEL_ID]: LEGACY_COMPUTER_MODEL,
  [OCTOBER_2026_COMPUTER_MODEL.id]: OCTOBER_2026_COMPUTER_MODEL,
  [DECEMBER_13_2026_COMPUTER_MODEL.id]: DECEMBER_13_2026_COMPUTER_MODEL,
  [DECEMBER_16_2026_COMPUTER_MODEL.id]: DECEMBER_16_2026_COMPUTER_MODEL,
  [DECEMBER_17_2026_COMPUTER_MODEL.id]: DECEMBER_17_2026_COMPUTER_MODEL,
  [DECEMBER_17_2026_POLICY_HEAD_COMPUTER_MODEL.id]: DECEMBER_17_2026_POLICY_HEAD_COMPUTER_MODEL,
  [DEFENSIVE_2026_COMPUTER_MODEL.id]: DEFENSIVE_2026_COMPUTER_MODEL,
  [CANDIDATE_A_COMPUTER_MODEL.id]: CANDIDATE_A_COMPUTER_MODEL,
  [CANDIDATE_B_COMPUTER_MODEL.id]: CANDIDATE_B_COMPUTER_MODEL,
  [CANDIDATE_C_COMPUTER_MODEL.id]: CANDIDATE_C_COMPUTER_MODEL,
});
// Preserve these model-to-runtime bindings when changing or rolling back the
// default. Retained games keep their model's calculation contract.
const COMPUTER_MODEL_SEARCH_POLICIES: Readonly<Record<string, ComputerResponsePolicy>> = Object.freeze({
  [DECEMBER_13_2026_COMPUTER_MODEL.id]: FAST_COMPUTER_RESPONSE_POLICY,
  [DECEMBER_16_2026_COMPUTER_MODEL.id]: FAST_COMPUTER_RESPONSE_POLICY,
  [DECEMBER_17_2026_COMPUTER_MODEL.id]: FAST_COMPUTER_RESPONSE_POLICY,
  [DECEMBER_17_2026_POLICY_HEAD_COMPUTER_MODEL.id]: FAST_COMPUTER_RESPONSE_POLICY,
  [DEFENSIVE_2026_COMPUTER_MODEL.id]: DEFENSIVE_COMPUTER_RESPONSE_POLICY,
});
// Public profile names/versions remain stable; retained model IDs keep their behavior.
const POLICY_HEAD_TAU_PROFILE = Object.freeze({ ...COMPUTER_PROFILES.tau, simulations: 128 });
export const computerEffectiveProfile = (modelId: string, profile: ComputerProfile) =>
  (modelId === DECEMBER_17_2026_POLICY_HEAD_COMPUTER_MODEL.id || modelId === DEFENSIVE_2026_COMPUTER_MODEL.id) && profile === 'tau'
    ? POLICY_HEAD_TAU_PROFILE : COMPUTER_PROFILES[profile];
export const computerModelSearchPolicy = (id: string) => Object.hasOwn(COMPUTER_MODEL_SEARCH_POLICIES, id) ? COMPUTER_MODEL_SEARCH_POLICIES[id] : null;
export const computerModelUpgradeAvailable = (id: string) => id !== CURRENT_COMPUTER_MODEL.id && Object.hasOwn(COMPUTER_MODELS, id);
export const getComputerModel = (id: string) => Object.hasOwn(COMPUTER_MODELS, id) ? COMPUTER_MODELS[id] : null;
/** Requests from cached clients predate model pinning and know only the original model. */
export const computerModelForCreation = (value: unknown): ComputerModel | null => value === undefined
  ? getComputerModel(LEGACY_COMPUTER_MODEL_ID) : typeof value === 'string' ? getComputerModel(value) : null;
/** Older clients offered the October model and omitted an explicit target. */
export const computerModelForUpgrade = (value: unknown): ComputerModel | null => value === undefined
  ? OCTOBER_2026_COMPUTER_MODEL : typeof value === 'string' ? getComputerModel(value) : null;
export type ComputerSeats = { p1: ComputerProfile | null; p2: ComputerProfile | null };
export type ComputerControl = {
  ownerId: string; seats: ComputerSeats; modelId: string; generation: number;
  lease: { deviceId: string; authContextId: string; expiresAt: number } | null;
  paused: boolean; singleStep: boolean; manual: boolean; takeoverTurn: number | null;
  declinedModelId: string | null;
};
export type ComputerProof = { deviceId: string; generation: number; modelId: string; profile: ComputerProfile; profileVersion: string; seed: number; attemptId: string };
export const isComputerProfile = (value: unknown): value is ComputerProfile => typeof value === 'string' && Object.hasOwn(COMPUTER_PROFILES, value);
export function parseComputerSeats(value: unknown): ComputerSeats | null {
  if (!value || typeof value !== 'object') return null;
  const seats = value as ComputerSeats;
  if (![seats.p1, seats.p2].every((seat) => seat === null || isComputerProfile(seat)) || (!seats.p1 && !seats.p2)) return null;
  return { p1: seats.p1, p2: seats.p2 };
}
export const createComputerControl = (ownerId: string, seats: ComputerSeats, modelId: string = CURRENT_COMPUTER_MODEL.id): ComputerControl => {
  if (!getComputerModel(modelId)) throw new Error('invalid_computer_model');
  return { ownerId, seats, modelId, generation: 0, lease: null, paused: false, singleStep: false, manual: false, takeoverTurn: null, declinedModelId: null };
};
/** Invalid persisted ownership must never turn into an ordinary human game. */
export function parseComputerControl(value: unknown): ComputerControl {
  const control = value as ComputerControl;
  if (!control || typeof control.ownerId !== 'string' || !control.ownerId || !parseComputerSeats(control.seats)
    || typeof control.modelId !== 'string' || !control.modelId || !Number.isSafeInteger(control.generation) || control.generation < 0
    || !['paused', 'singleStep', 'manual'].every((key) => typeof (control as unknown as Record<string, unknown>)[key] === 'boolean')
    || !(control.takeoverTurn === null || (Number.isSafeInteger(control.takeoverTurn) && control.takeoverTurn >= 0))
    || !(control.declinedModelId === null || typeof control.declinedModelId === 'string')
    || !(control.lease === null || (typeof control.lease.deviceId === 'string' && control.lease.deviceId.length > 0 && control.lease.deviceId.length <= 128 && typeof control.lease.authContextId === 'string' && Number.isFinite(control.lease.expiresAt)))) throw new Error('invalid_computer_control');
  return structuredClone(control);
}
export function computerProfileFor(control: ComputerControl | undefined, side: 'P1' | 'P2', turnIndex: number): ComputerProfile | null {
  return !control || control.manual || control.takeoverTurn === turnIndex ? null : control.seats[side === 'P1' ? 'p1' : 'p2'];
}
export function computerCommandError(control: ComputerControl, input: { ownerId: string; authContextId: string; side: 'P1' | 'P2'; turnIndex: number; proof: unknown; now: number }): string | null {
  if (control.ownerId !== input.ownerId) return 'computer_owner_required';
  const profile = computerProfileFor(control, input.side, input.turnIndex);
  if (!profile) return input.proof === undefined ? null : 'computer_control_changed';
  const proof = input.proof as ComputerProof | undefined;
  if (!proof || control.paused || !control.lease || control.lease.expiresAt <= input.now || control.lease.authContextId !== input.authContextId
    || proof.deviceId !== control.lease.deviceId || proof.generation !== control.generation) return 'computer_control_changed';
  if (proof.modelId !== control.modelId || !getComputerModel(proof.modelId) || proof.profile !== profile || proof.profileVersion !== COMPUTER_PROFILES[profile].version
    || !Number.isSafeInteger(proof.seed) || proof.seed < 0 || typeof proof.attemptId !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(proof.attemptId)) return 'invalid_computer_proof';
  return null;
}
/** Called inside the room's serialized, durable mutation path. All control changes fence old workers. */
export function changeComputerControl(control: ComputerControl, input: { ownerId: string; authContextId: string; deviceId: unknown; generation: unknown; action: unknown; targetModelId?: unknown; turnIndex: number; now: number }): ComputerControl {
  if (input.ownerId !== control.ownerId) throw new Error('computer_owner_required');
  if (typeof input.deviceId !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(input.deviceId)) throw new Error('invalid_device');
  if (input.generation !== control.generation) throw new Error('computer_control_changed');
  const next = structuredClone(control);
  const owned = control.lease?.deviceId === input.deviceId && control.lease.authContextId === input.authContextId && control.lease.expiresAt > input.now;
  if (input.action === 'acquire' || input.action === 'switch' || input.action === 'resume-here') {
    if (input.action === 'acquire' && control.lease && control.lease.expiresAt > input.now && !owned) throw new Error('computer_device_busy');
    if (!owned || input.action === 'switch' || input.action === 'resume-here') next.generation++;
    next.lease = { deviceId: input.deviceId, authContextId: input.authContextId, expiresAt: input.now + COMPUTER_TIMING.leaseMs };
    if (input.action === 'resume-here') {
      next.paused = false;
      next.singleStep = false;
      next.manual = false;
      next.takeoverTurn = null;
    }
    return next;
  }
  if (!owned) throw new Error('computer_control_changed');
  if (input.action === 'renew') { next.lease!.expiresAt = input.now + COMPUTER_TIMING.leaseMs; return next; }
  next.generation++;
  if (input.action === 'release') next.lease = null;
  else if (input.action === 'pause') { next.paused = true; next.singleStep = false; }
  else if (input.action === 'resume' || input.action === 'step') { next.paused = false; next.singleStep = input.action === 'step'; }
  else if (input.action === 'takeover') { next.takeoverTurn = input.turnIndex; next.paused = false; }
  else if (input.action === 'manual') { next.manual = true; next.paused = false; }
  else if (input.action === 'upgrade' || input.action === 'decline-upgrade') {
    const target = computerModelForUpgrade(input.targetModelId);
    if (!target) throw new Error('invalid_computer_model');
    if (input.action === 'upgrade') { next.modelId = target.id; next.declinedModelId = null; }
    else next.declinedModelId = target.id;
  }
  else throw new Error('invalid_computer_action');
  return next;
}
