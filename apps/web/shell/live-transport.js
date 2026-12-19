import {isObsoleteComputerRejection} from './computer-recovery.js';
import { activeDecisionLineage } from './decision-history.js';
import {isCompletedGame} from './game-lifecycle.js';
import { createRulesExecutor } from '../board/rules-runtime.js';
import { CURRENT_COMPUTER_MODEL, computerProfileFor } from '../generated/packages/shared-types/src/computer-play.js';
import { STORAGE_GENERATION_HEADER } from "../generated/packages/shared-types/src/storage-policy.js";
import { issueDiagnostics } from "./issue-diagnostics.js";
import { RECOVERY_DIAGNOSTICS } from '../generated/packages/shared-types/src/recovery-diagnostics.js';
import { serializeState, listLegalActions, resolveToStability } from "../generated/packages/game-engine/src/index.js";
import { loadIdentity, saveIdentity } from "./persistence.js";
import { defaultNotationForAction, rebaseProjectedMetadata } from "./optimistic-live.js";
import { buildStaticGameCardFromGame, normalizeStaticGameCard } from "./static-game-cards.js";
import { createCommandJournal } from "./command-journal.js";
import { HOME_PAGE_LIMIT, POSITION_PROJECTION, ACTION_CONTRACT_HEADER, ACTION_CONTRACT_VERSION, SYNC_PROTOCOL_VERSION, SYNC_TIMING, SYNC_LIMITS, LIVE_HISTORY, SHARED_OPERATIONS, commandFingerprint, isReconcileResponse, isCommandOutcome, isSyncRevision, isSyncCommand, canonicalCommandJson } from "../generated/packages/shared-types/src/sync-protocol.js";

import { applyHistoryIntent, historyMoveKey, needsRecoveryAction } from "./recovery-view.js";
import { activityStateActorSide } from "./activity-affiliation.js";

const clone = (value) => structuredClone(value);
const projectionControlKey = game => JSON.stringify({
  ownershipMode: game?.ownershipMode, selfPlayMode: game?.selfPlayMode,
  canRecordMove: game?.canRecordMove, canEndTurn: game?.canEndTurn,
  control: game?.control, canControlComputer: game?.canControlComputer,
  p1: game?.player1?.identityId, p2: game?.player2?.identityId,
  myRole: game?.myRole, myRoles: game?.myRoles,
  inHistoryMode: game?.inHistoryMode, historyIndex: game?.historyIndex, historyTurnIndex: game?.historyTurnIndex,
  // A renewal changes expiry, not authority. Generation/device/owner changes
  // must still fence work, even if the board and gameplay revision stay put.
  computer: game?.computer ? { ...game.computer,
    lease: game.computer.lease ? { ...game.computer.lease, expiresAt: undefined } : null,
  } : null,
});
const sameProjectionAuthority = (left, right) => Boolean(left && right
  && left.gameplayRevision === right.gameplayRevision
  && serializeState(left.board.state) === serializeState(right.board.state)
  && projectionControlKey(left) === projectionControlKey(right));
// A validated, unresolved receipt is pending durable intent, not a failed
// request. Private identity prevents external error messages impersonating it.
const unresolvedCommandOutcome = Symbol('unresolved-command-outcome');
const validGameShape = (game, gameId) => {
  const state = game?.board?.state;
  return typeof gameId === "string" && gameId.length > 0 && game?.id === gameId
    && typeof game.createdAt === "string" && Number.isFinite(Date.parse(game.createdAt))
    && typeof game.updatedAt === "string" && Number.isFinite(Date.parse(game.updatedAt))
    && isSyncRevision(game.gameplayRevision) && state !== null && typeof state === "object" && !Array.isArray(state)
    && ["P1", "P2"].includes(state.sideToMove) && isSyncRevision(state.turnIndex) && Array.isArray(state.pieces)
    && Array.isArray(game.moves) && Array.isArray(game.turns);
};
export const validSyncSnapshot = (game, gameId) => game?.positionOnly !== true && validGameShape(game, gameId);
const getNextSeat = (seat) => (seat === "Player 1" ? "Player 2" : "Player 1");
const hasGameplayRole = game => game?.myRole === "Both Players"
  || [game?.myRole, ...(Array.isArray(game?.myRoles) ? game.myRoles : [])]
    .some(role => role === "Player 1" || role === "Player 2");
const getActiveTurn = (game) => game.turns?.[game.turns.length - 1] ?? null;
const getSideToMoveSeat = (game) => (game.board?.state?.sideToMove === "P1" ? "Player 1" : "Player 2");
const getControlSeatForTurn = (state, turnOwnerSeat) => {
  const continuation = state?.continuation;
  if (!continuation) {
    return turnOwnerSeat;
  }
  if (continuation.type === "push" && continuation.phase === "retreat") {
    return getNextSeat(turnOwnerSeat);
  }
  return turnOwnerSeat;
};

const createIdentity = (random = Math.random) => `id-${random().toString(36).slice(2, 10)}`;
const createClientCommandId = ({ gameId, identityId, random = Math.random }) => {
  const now = Date.now().toString(36);
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `v2:${crypto.randomUUID()}`;
  }
  const rand = Math.floor(random() * Number.MAX_SAFE_INTEGER).toString(36);
  return `v2:${now}:${rand}`;
};

const readJson = async (response) => {
  try {
    return await response.json();
  } catch {
    return {};
  }
};

const mustOk = async (response) => {
  const body = await readJson(response);
  if (!response.ok || body.ok === false) {
    const error = new Error(body.error || `HTTP_${response.status}`);
    error.code = body.error || `HTTP_${response.status}`;
    error.body = body;
    error.status = response.status;
    const retryAfter = response.headers?.get?.("Retry-After");
    if (retryAfter) {
      const seconds = Number(retryAfter);
      const until = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now();
      if (Number.isFinite(until) && until > 0) error.retryAfterMs = Math.min(until, SYNC_TIMING.maximumRetryAfterMs);
    }
    error.diagnosticEvidence = response.righeltDiagnosticEvidence;
    throw error;
  }
  return body;
};

const isVerboseClientLoggingEnabled = (storage) => {
  const processEnvFlag =
    typeof process !== "undefined" && process?.env?.RIGHELT_VERBOSE_CLIENT_LOGS
      ? String(process.env.RIGHELT_VERBOSE_CLIENT_LOGS).toLowerCase()
      : "";
  const globalFlag =
    typeof globalThis !== "undefined" && (globalThis.__RIGHELT_VERBOSE_CLIENT_LOGS || globalThis.__RIGHELT_VERBOSE_LIVE_TRANSPORT_LOGS)
      ? String(globalThis.__RIGHELT_VERBOSE_CLIENT_LOGS || globalThis.__RIGHELT_VERBOSE_LIVE_TRANSPORT_LOGS).toLowerCase()
      : "";
  const storageFlag = storage?.getItem?.("righelt.verboseClientLogs");
  const value = processEnvFlag || globalFlag || (typeof storageFlag === "string" ? storageFlag.toLowerCase() : "");
  return value === "1" || value === "true" || value === "yes" || value === "on" || value === "verbose";
};

export const createLiveTransportStore = ({
  storage,
  fetcher = fetch,
  random = Math.random,
  shouldDeferCommandSend = () => false,
  commandJournal = null,
  auth = null,
  timing = SYNC_TIMING,
  beforeReconcile = async () => {},
  onDiagnostic = () => {},
  onOptimisticRecalculation = () => {},
  rulesExecutor = createRulesExecutor(),
} = {}) => {
  let active = true;
  const recoveryDiagnosticTimers = new Map();
  const requestRecoveryOwners = new WeakMap();
  let rulesGameId = null;
  let rulesVisible = !globalThis.document?.hidden;
  let rulesEpoch = 0;
  const assertRulesContext = (epoch, gameId) => {
    if (rulesExecutor.asynchronous && (rulesEpoch !== epoch || rulesGameId !== gameId || !rulesVisible)) {
      throw Object.assign(new Error("rules_cancelled"), { code: "rules_cancelled" });
    }
  };
  const assertActive = () => { if (!active) throw Object.assign(new Error("session_changed"), { code: "session_changed" }); };
  commandJournal ??= createCommandJournal({
    ...(auth?.storageGeneration ? { databaseName: `righelt.online-commands.storage.${auth.storageGeneration}.${auth?.enabled ? auth.session.contextId || "anonymous" : "guest"}` } : auth?.enabled ? { databaseName: `righelt.online-commands.account-v1.${auth.session.contextId || "anonymous"}` } : {}),
    isCurrent: () => active,
  });
  let serverActionContract = null;
  const rawFetcher = fetcher;
  const reportGameplayDiagnostic = event => {
    try { if (active) onDiagnostic(event); } catch { /* Diagnostics cannot affect gameplay. */ }
  };
  const recoveryRelation = (gameId, owner) => {
    const current = gameId ? getOptimisticState(gameId) : null;
    if (!owner || !current?.recoveryEpisodeId) return current?.recoveryEpisodeId ? 'unrelated' : 'none';
    return owner.episodeId === current.recoveryEpisodeId
      && owner.recoveryGeneration === current.recoveryGeneration
      && owner.connectionGeneration === current.connectionRecoveryEpoch ? 'active' : 'unrelated';
  };
  fetcher = async (url, init = {}, evidence = {}) => {
    assertActive();
    if (init.method === "POST" && typeof init.body === "string") init = { ...init, body: JSON.stringify({ ...JSON.parse(init.body), protocolVersion: SYNC_PROTOCOL_VERSION }) };
    const requestId = crypto.randomUUID(), started = Date.now();
    const gameId = /\/games\/([^/?]+)/.exec(url)?.[1];
    const requestOwner = requestRecoveryOwners.get(evidence) ?? null;
    const routeKind = /\/games\/[^/?]+\/([^/?]+)/.exec(url)?.[1];
    Object.assign(evidence, { requestId, status: null, durationMs: 0, serverBuild: "unavailable", requestPhase: "headers",
      requestKind: ["apply", "end-turn", "reconcile"].includes(routeKind) ? routeKind : "read",
      activeEpisodeRelation: recoveryRelation(gameId, requestOwner) });
    if (gameId && ["apply", "end-turn", "reconcile"].includes(evidence.requestKind)) reportGameplayDiagnostic({
      type: 'gameplay_request_started', gameId, requestId, requestKind: evidence.requestKind,
      result: 'started', pendingCount: getOptimisticState(gameId).pendingCommands.length,
      gameplayRevision: gameById.get(gameId)?.gameplayRevision,
      recoveryEpisodeId: getOptimisticState(gameId).recoveryEpisodeId,
    });
    init = { ...init, headers: { ...init.headers, "X-Righelt-Request-Id": requestId, [ACTION_CONTRACT_HEADER]: String(ACTION_CONTRACT_VERSION), [LIVE_HISTORY.requestHeader]: LIVE_HISTORY.requestValue, ...(auth?.storageGeneration ? { [STORAGE_GENERATION_HEADER]: auth.storageGeneration } : {}) } };
    let response;
    try { response = await rawFetcher(url, init); }
    catch(error) {
      const data = { ...evidence, durationMs: Date.now() - started, status: null, stage: "request_failed", serverBuild: "unavailable" };
      if (error && typeof error === "object") error.diagnosticEvidence = data;
      data.activeEpisodeRelation = recoveryRelation(gameId, requestOwner);
      if (gameId && !init.signal?.aborted) getOptimisticState(gameId).requestEvidence = data;
      if (gameId) reportGameplayDiagnostic({ type:'gameplay_request_failed', gameId, requestId,
        requestKind:evidence.requestKind, result:'failed', blockReason:error?.code ?? 'unavailable',
        pendingCount:getOptimisticState(gameId).pendingCommands.length,
        gameplayRevision:gameById.get(gameId)?.gameplayRevision,
        recoveryEpisodeId:getOptimisticState(gameId).recoveryEpisodeId });
      throw error;
    }
    Object.assign(evidence, { status: response.status, durationMs: Date.now() - started, serverBuild: response.headers?.get?.("X-Righelt-Server-Build") ?? "unavailable", requestPhase: "body" });
    const data = { ...evidence, stage: "response_received" };
    data.activeEpisodeRelation = recoveryRelation(gameId, requestOwner);
    response.righeltDiagnosticEvidence = data;
    if (gameId && !init.signal?.aborted) {
      const optimistic = getOptimisticState(gameId);
      data.gameId = gameId;
      optimistic.requestEvidence = data;
      if (optimistic.incidentId) issueDiagnostics.capture(`recovery:${gameId}`, data);
    }
    if (gameId && ["apply", "end-turn", "reconcile"].includes(evidence.requestKind)) reportGameplayDiagnostic({
      type: response.ok ? 'gameplay_response_received' : 'gameplay_request_failed', gameId, requestId,
      requestKind:evidence.requestKind, status:response.status, result:response.ok ? 'succeeded' : 'failed',
      blockReason:response.ok ? undefined : 'unavailable', pendingCount:getOptimisticState(gameId).pendingCommands.length,
      gameplayRevision:gameById.get(gameId)?.gameplayRevision,
      recoveryEpisodeId:getOptimisticState(gameId).recoveryEpisodeId,
    });
    assertActive();
    const responseGeneration = response.headers?.get?.(STORAGE_GENERATION_HEADER);
    if (auth?.storageGeneration && responseGeneration && responseGeneration !== auth.storageGeneration) throw Object.assign(new Error("storage_reset"), { code: "storage_reset", diagnosticEvidence: data });
    if (auth?.storageGeneration && !responseGeneration && response.ok) throw Object.assign(new Error("storage_generation_unverified"), { code: "storage_generation_unverified", diagnosticEvidence: data });
    const advertisedContract = response.headers?.get?.(ACTION_CONTRACT_HEADER);
    serverActionContract = advertisedContract == null ? null : Number(advertisedContract);
    const json = response.json.bind(response);
    response.json = async () => { const body = await json(); assertActive(); return body; };
    return response;
  };
  let identityId = auth?.enabled ? auth.session.account?.id || "" : loadIdentity(storage);
  if (!auth?.enabled && !identityId) {
    identityId = createIdentity(random);
    saveIdentity(storage, identityId);
  }

  let games = [];
  let gameById = new Map();
  const computerDisplays = new Map();
  let homeGameCardById = new Map();
  const completedReviewPreviewByKey = new Map();
  let activeHomeRead = null;
  let homeListRevision = 0;
  const homeMembershipFields = card => ({gameplayRevision:card?.gameplayRevision,status:card?.confirmedOutcomeStatus,count:card?.moveCount,lastMoveAt:card?.lastMoveAt,
    selfPlayMode:card?.selfPlayMode,myRole:card?.myRole,myRoles:card?.myRoles,player1Id:card?.player1?.identityId,player2Id:card?.player2?.identityId,
    player1Profile:card?.player1?.profile,player2Profile:card?.player2?.profile,player1Computer:card?.player1?.computerProfile,player2Computer:card?.player2?.computerProfile});
  const homeMembershipSignature = card => JSON.stringify(homeMembershipFields(card));
  const recordHomeProjectionChange = (previous,next,source) => {
    const old=homeMembershipFields(previous),fresh=homeMembershipFields(next);
    logDiagnostic('info','home_projection_changed',{gameId:next.id,source,revision:homeListRevision,
      changedFields:Object.keys(fresh).filter(key=>JSON.stringify(old[key])!==JSON.stringify(fresh[key])),
      previousGameplayRevision:old.gameplayRevision,nextGameplayRevision:fresh.gameplayRevision,
      previousStatus:old.status,nextStatus:fresh.status,previousCount:old.count,nextCount:fresh.count,
      previousRole:old.myRole,nextRole:fresh.myRole,previousRoles:old.myRoles,nextRoles:fresh.myRoles},{verboseOnly:true});
  };
  const isStaleHomeEvidence = (incoming,current) => Number.isSafeInteger(current?.eventSeq) &&
    (!Number.isSafeInteger(incoming?.eventSeq) || incoming.eventSeq < current.eventSeq ||
      (incoming.eventSeq === current.eventSeq && (incoming.gameplayRevision ?? -1) < (current.gameplayRevision ?? -1)));
  const installAuthoritativeHomeCard = (game, eventSeq) => {
    const next = buildStaticGameCardFromGame(game, {eventSeq, confirmed:true});
    if(isStaleHomeEvidence(next,homeGameCardById.get(next.id)))return;
    if (homeMembershipSignature(homeGameCardById.get(game.id)) !== homeMembershipSignature(next)) {
      homeListRevision++;
      recordHomeProjectionChange(homeGameCardById.get(game.id),next,'authoritative');
    }
    homeGameCardById.set(game.id,next);
  };
  const lastEventSeqByGameId = new Map();
  const positions = new Map();
  const positionFlights = new Map();
  let positionGameId = null;
  const optimisticStateByGameId = new Map();
  // Storage recovery owns asynchronous work separately from game projections.
  const journalRecoveryByOwner = new WeakMap();
  const uncertainSharedAdmissions = new WeakMap();
  const historyIntentByGameId = new Map();
  const historyCheckpointByIntent = new WeakMap(), historyCheckpointData = new WeakMap(), liveHistoryCheckpoints = new Map();
  const historyCache = new Map();
  const completedUndoEligibility = new Map();
  const historyRequests = new Map();
  const historyReadQueue = [];
  let activeHistoryReads = 0;
  const historyLoads = new Map();
  const sharedWaiters = new Map();
  const listeners = new Set();
  const syncMetrics = {
    httpConfirmFailed: 0,
    wsConfirmedAfterHttpFail: 0,
    confirmTimeoutRefresh: 0,
    trueDesync: 0,
  };
  const logDiagnostic = (level, event, payload = {}, { verboseOnly = false } = {}) => {
    if (verboseOnly && !isVerboseClientLoggingEnabled(storage)) {
      return;
    }
    const entry = {
      event,
      at: new Date().toISOString(),
      ...payload,
    };
    const logger = level === "warn" ? console.warn : level === "error" ? console.error : console.info;
    logger(JSON.stringify(entry));
  };

  const emitChange = (change) => {
    if (!active) return;
    for (const listener of listeners) {
      listener(change);
    }
  };

  const incrementSyncMetric = (name, gameId = null) => {
    if (!Object.hasOwn(syncMetrics, name)) {
      return;
    }
    syncMetrics[name] += 1;
    emitChange({ type: "sync_metric_updated", metric: name, value: syncMetrics[name], gameId });
  };

  const subscribe = (listener) => {
    if (typeof listener !== "function") {
      return () => {};
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const unsubscribe = (listener) => {
    listeners.delete(listener);
  };

  const getOptimisticState = (gameId) => {
    if (!optimisticStateByGameId.has(gameId)) {
      optimisticStateByGameId.set(gameId, {
        pendingCommands: [],
        inflightCommandId: null,
        syncStatus: "ready",
        derivedGame: null,
        commandResults: new Map(),
        retryTimer: null,
        confirmingCommandId: null,
        retryAttempt: 0,
        confirmDeadlineAt: 0,
        budgetTimer: null,
        attempt: null,
        storageBlocked: false,
        confirmationOverdue: false,
        socketAuthorityRequired: false,
        connectionFailed: false,
        hydrated: false,
        outcomes: new Map(),
        admission: Promise.resolve(),
      });
    }
    return optimisticStateByGameId.get(gameId);
  };

  const clearRetryState = (optimistic) => {
    if (optimistic.retryTimer) {
      clearTimeout(optimistic.retryTimer);
      optimistic.retryTimer = null;
    }
    if (optimistic.budgetTimer) clearTimeout(optimistic.budgetTimer);
    optimistic.budgetTimer = null;
    optimistic.budgetCommandId = null;
    optimistic.confirmationOverdue = false;
    optimistic.confirmingCommandId = null;
    optimistic.retryAttempt = 0;
    optimistic.confirmDeadlineAt = 0;
  };

  // A fresh lease renewal changes no gameplay or human authority. Keep shared
  // mutations serialized, while admitting explicit human play through the normal
  // durable command path. Any uncertain recovery or changed owner still fences it.
  const hasOnlySafeHumanRenewal = (game, optimistic) => {
    if (!game) return false;
    if (optimistic.pendingCommands.length !== 1 || optimistic.storageBlocked || optimistic.unsavedCommand
      || optimistic.forceSnapshot || optimistic.recoveryPromise || optimistic.recoveryIssue || optimistic.upgradeRequired
      || optimistic.confirmationOverdue || optimistic.retryAttempt > 0 || optimistic.syncStatus === 'confirming') return false;
    const pending = optimistic.pendingCommands[0], envelope = pending.envelope, values = envelope?.payload?.values;
    const control = game.computer, state = game.board?.state, now = Date.now();
    // Account projections intentionally redact the lease's private auth context.
    // A redacted lease is compatible only with the exact currently signed-in
    // owner and this locally admitted envelope, never an absent/mismatched session.
    const currentAccountEnvelope = Boolean(auth?.enabled && auth.session.authenticated
      && auth.session.account?.id === identityId && /^[a-f0-9]{64}$/.test(auth.session.contextId ?? '')
      && envelope?.authContextId === auth.session.contextId);
    const leaseContextMatches = control?.lease?.authContextId === (envelope?.authContextId ?? '')
      || currentAccountEnvelope && control?.lease?.authContextId === undefined;
    if (pending.kind !== 'shared' || envelope?.payload?.operation !== 'computer-control' || values?.action !== 'renew'
      || !control || control.ownerId !== identityId || game.canControlComputer === false
      || !state || state.outcome?.status !== 'ongoing' || !(game.canRecordMove || game.canEndTurn)
      || control.paused || control.manual || values.generation !== control.generation
      || !control.lease || values.deviceId !== control.lease.deviceId || control.lease.expiresAt <= now
      || envelope.identityId !== identityId || auth?.enabled && !currentAccountEnvelope
      || !leaseContextMatches || envelope.expectedGameplayRevision !== game.gameplayRevision
      || serializeState(envelope.expectedState) !== serializeState(state)
      || !Number.isFinite(envelope.submittedAt) || envelope.submittedAt > now
      || now - envelope.submittedAt >= timing.confirmationBudgetMs
      || optimistic.connectionRecovering && pending.sharedRecoveryEpoch !== optimistic.connectionRecoveryEpoch) return false;
    const turnIndex = game.currentTurn?.index ?? state.turnIndex ?? 0;
    const actor = activityStateActorSide(state);
    return Boolean(actor && !computerProfileFor(control, actor, turnIndex));
  };

  // Read-only admission for an explicit Undo that will wait for this exact
  // serialized renewal. Shared command admission itself remains unchanged.
  const getUndoRenewalAdmission = gameId => {
    const game = gameById.get(gameId), optimistic = optimisticStateByGameId.get(gameId);
    if (!active || !optimistic || optimistic.admissionProjection || optimistic.projectionJob?.pending || !hasOnlySafeHumanRenewal(game, optimistic)) return null;
    const envelope = optimistic.pendingCommands[0].envelope;
    return Object.freeze({ commandId: envelope.clientCommandId, fingerprint: envelope.fingerprint, deviceId: envelope.payload.values.deviceId,
      generation: envelope.payload.values.generation, revision: game.gameplayRevision });
  };

  const decorateGameWithSync = (game, gameId) => {
    const optimistic = getOptimisticState(gameId);
    const next = clone(game);
    next.pendingMoves = Array.isArray(next.pendingMoves) ? next.pendingMoves : [];
    next.pendingCommandCount = optimistic.pendingCommands.length;
    next.pendingComputerControl = optimistic.pendingCommands.length > 0 && optimistic.pendingCommands.every(command => command.kind === 'shared' && command.envelope?.payload?.operation === 'computer-control');
    const pendingControl = next.pendingComputerControl && optimistic.pendingCommands.length === 1 ? optimistic.pendingCommands[0].envelope : null;
    const controlValues = pendingControl?.payload?.values;
    // Read-only presentation metadata. The durable envelope and all sync gates stay authoritative.
    next.pendingComputerControlRequest = pendingControl ? { action: controlValues?.action, deviceId: controlValues?.deviceId, generation: controlValues?.generation, submittedAt: pendingControl.submittedAt } : null;
    const historyLoad = historyLoads.get(gameId);
    next.historyLoading = Boolean(historyLoad?.loading);
    next.historyLoadError = historyLoad?.error ?? null;
    next.historyLoadIndex = historyLoad?.index ?? null;
    next.historyLoadTurnIndex = historyLoad?.turnIndex ?? null;
    const pendingState = (optimistic.pendingCommands[0] ?? optimistic.unsavedCommand)?.envelope?.expectedState;
    // During a forced retreat the defender acts within the attacker’s turn.
    // Resolve the captured command actor before an optimistic turn change.
    next.pendingActorSide = activityStateActorSide(pendingState);
    next.pendingComputerSaveStartedAt = optimistic.pendingCommands.length && optimistic.pendingCommands.every(command => command.computer)
      ? Math.min(...optimistic.pendingCommands.map(command => Date.parse(command.queuedAt))) : null;
    next.pendingComputerProfile = next.pendingComputerSaveStartedAt != null ? optimistic.pendingCommands[0]?.computer?.profile : null;
    next.liveCurrentSnapshot = clone(next.liveCurrentSnapshot ?? next.board?.state ?? next.currentSnapshot ?? null);
    next.syncStatus = optimistic.storageBlocked ? "storage-blocked" : optimistic.syncStatus;
    next.storageBlocked = optimistic.storageBlocked;
    next.unsavedCommand = Boolean(optimistic.unsavedCommand);
    next.confirmationOverdue = optimistic.confirmationOverdue || Boolean(optimistic.pendingCommands.length && optimistic.confirmDeadlineAt && Date.now() >= optimistic.confirmDeadlineAt);
    next.recoveryStartedAt = optimistic.recoveryStartedAt ?? null;
    next.recoveryEpisodeId = optimistic.recoveryEpisodeId ?? null;
    next.recoveryGeneration = optimistic.recoveryGeneration ?? 0;
    next.recoveryIssue = optimistic.recoveryIssue ?? null;
    next.connectionFailed = optimistic.connectionFailed === true;
    next.incidentId = optimistic.incidentId ?? null;
    next.recovering = optimistic.connectionFailed === true || optimistic.connectionRecovering === true || optimistic.syncStatus === "confirming" || next.confirmationOverdue;
    next.upgradeRequired = optimistic.upgradeRequired === true;
    next.storageLimitReached = optimistic.storageError?.code === "command_limit_reached" || /limit/.test(optimistic.storageError?.message ?? "");
    next.rulesChecking = Boolean(optimistic.admissionProjection || optimistic.projectionJob?.pending);
    // A read-only HTTP fallback may settle a viewer's recovery presentation,
    // but its socket fence remains authoritative. If a later snapshot grants
    // that identity a player role, it still cannot act until socket readiness.
    next.sharedMutationsBlocked = next.rulesChecking || optimistic.storageBlocked || next.recovering || next.upgradeRequired
      || optimistic.socketAuthorityRequired || optimistic.pendingCommands.some(command=>command.kind === "shared");
    const authoritative = gameById.get(gameId);
    const humanPermissionWithdrawn = authoritative?.canRecordMove === false && authoritative?.canEndTurn !== true;
    next.gameplayMutationsBlocked = humanPermissionWithdrawn || optimistic.socketAuthorityRequired
      || next.sharedMutationsBlocked && !(!next.rulesChecking && hasOnlySafeHumanRenewal(game, optimistic));
    applyHistoryIntent(next, historyIntentByGameId.get(gameId), identityId);
    const selectedProof = next.inHistoryMode && !next.historyLoading && isCompletedGame(authoritative)
      ? completedUndoEligibility.get(historyKey(gameId, next.gameplayRevision, next.inspectedDecision?.moveId)) : null;
    next.completedUndoEligibility = selectedProof ? clone(selectedProof) : null;
    if (next.gameplayMutationsBlocked) {
      next.canRecordMove = false;
      next.canEndTurn = false;
    }
    return next;
  };

  const recalculateOptimisticGame = (gameId) => {
    onOptimisticRecalculation(gameId);
    const optimistic = getOptimisticState(gameId);
    const authoritativeGame = optimistic.externalPreview ?? gameById.get(gameId);
    optimistic.commandResults = new Map();

    if (!authoritativeGame) {
      optimistic.derivedGame = null;
      return { ok: true, game: null };
    }

    // Shared admission changes submission permissions, not the board. Keep its
    // durable recovery fence without creating a worker for an empty move queue.
    const queue = optimistic.pendingCommands.filter(command => command.kind !== "shared");
    if (queue.length === 0) {
      rulesExecutor.cancel(`project:${gameId}`);
      optimistic.projectionJob = null;
      optimistic.derivedGame = decorateGameWithSync(authoritativeGame, gameId);
      return { ok: true, game: optimistic.derivedGame };
    }

    // Recovery owns saved intent. A fresh load starts with authority, while an
    // already-published tentative board must survive unknown receipts. Neither
    // case needs speculative recomputation while hidden or confirming.
    if (rulesExecutor.asynchronous && (optimistic.syncStatus === "confirming" || !rulesVisible || gameId !== rulesGameId)) {
      rulesExecutor.cancel(`project:${gameId}`);
      optimistic.projectionJob = null;
      optimistic.derivedGame = decorateGameWithSync(optimistic.derivedGame ?? authoritativeGame, gameId);
      return { ok: true, game: optimistic.derivedGame };
    }
    if (optimistic.admissionProjection) return { ok: true, game: optimistic.derivedGame };
    const signature = queue.map(command => command.clientCommandId).join("|");
    const previous = optimistic.projectionJob;
    if (previous?.base === authoritativeGame && previous.signature === signature) {
      if (previous.result) return installProjection(gameId, previous.result);
      optimistic.derivedGame = decorateGameWithSync(optimistic.derivedGame ?? authoritativeGame, gameId);
      return { ok: true, game: optimistic.derivedGame };
    }
    const job = optimistic.projectionJob = { base: authoritativeGame, signature, pending: true };
    const projection = rulesExecutor.project(`project:${gameId}`, { authoritativeGame, identityId, queue });
    if (!projection?.then) { job.pending = false; job.result = projection; return installProjection(gameId, projection); }
    job.promise = projection.then(result => {
      if (!active || optimistic.projectionJob !== job) return;
      job.pending = false; job.result = result;
      installProjection(gameId, result);
      emitChange({ type: "rules_projected", gameId });
    }).catch(error => {
      if (!active || optimistic.projectionJob !== job) return;
      job.pending = false;
      if (error.code !== "rules_cancelled") logDiagnostic("error", "rules_projection_failed", { gameId, message: error.message });
      optimistic.derivedGame = decorateGameWithSync(optimistic.derivedGame ?? authoritativeGame, gameId);
      emitChange({ type: "rules_projection_stopped", gameId });
    });
    optimistic.derivedGame = decorateGameWithSync(optimistic.derivedGame ?? authoritativeGame, gameId);
    return { ok: true, game: optimistic.derivedGame };
  };

  const installProjection = (gameId, projection) => {
    const optimistic = getOptimisticState(gameId);
    if (!projection.ok) {
      optimistic.derivedGame = decorateGameWithSync(optimistic.derivedGame ?? gameById.get(gameId), gameId);
      return projection;
    }
    optimistic.commandResults = projection.commandResults;
    optimistic.derivedGame = decorateGameWithSync(projection.game, gameId);
    return { ok: true, game: optimistic.derivedGame };
  };

  const clearOptimisticQueue = (
    gameId,
    { notice = "", syncStatus = "ready", changeType = "optimistic_queue_cleared", clientCommandId = null } = {},
  ) => {
    const optimistic = getOptimisticState(gameId);
    // Only commands still deferred behind a failed local creation are safe to cancel.
    // Submitted/unknown commands retain their journal and handles until receipts resolve them.
    const removed = optimistic.pendingCommands.filter((command) => shouldDeferCommandSend(gameId, command));
    optimistic.pendingCommands = optimistic.pendingCommands.filter((command) => !removed.includes(command));
    for (const command of removed) {
      void commandJournal.remove(command.envelope).catch((error) => blockStorage(gameId, error, command));
      emitChange({ type: "optimistic_rollback", gameId, clientCommandId: command.clientCommandId, failureNotice: notice });
    }
    if (!optimistic.pendingCommands.length) { clearRetryState(optimistic); optimistic.inflightCommandId = null; }
    optimistic.commandResults = new Map();
    optimistic.syncStatus = optimistic.pendingCommands.length ? "confirming" : syncStatus;
    recalculateOptimisticGame(gameId);
    emitChange({ type: changeType, gameId, clientCommandId, failureNotice: notice });
  };

  const upsertGame = (game, {homeEventSeq=lastEventSeqByGameId.get(game.id) ?? null} = {}) => {
    const next = clone(game);
    getOptimisticState(next.id).externalPreview = null;
    gameById.set(next.id, next);
    installAuthoritativeHomeCard(next,homeEventSeq);
    const current = games.filter((entry) => entry.id !== next.id);
    current.push(next);
    current.sort((left, right) => {
      const leftTs = left.lastMoveAt || left.createdAt;
      const rightTs = right.lastMoveAt || right.createdAt;
      return rightTs.localeCompare(leftTs);
    });
    games = current;
    recalculateOptimisticGame(next.id);
    return next;
  };

  const upsertGameSnapshot = ({ game, eventSeq = null, clientCommandId = null, changeType = "authoritative_update", publish = true }) => {
    if (!active) return null;
    if (!game) {
      return null;
    }

    const position = positions.get(game.id);
    if (position && (game.gameplayRevision < position.gameplayRevision || (eventSeq !== null && eventSeq < position.positionEventSeq))) return null;
    positions.delete(game.id);
    const nextEventSeq = typeof eventSeq === "number" && Number.isFinite(eventSeq) ? eventSeq : null;
    const currentEventSeq = nextEventSeq !== null ? lastEventSeqByGameId.get(game.id) ?? 0 : null;
    const staleSnapshotIgnored = nextEventSeq !== null && currentEventSeq !== null && nextEventSeq < currentEventSeq;
    const authoritative = staleSnapshotIgnored ? gameById.get(game.id) ?? null : upsertGame(game,{homeEventSeq:nextEventSeq});
    if (staleSnapshotIgnored) {
      logDiagnostic(
        "info",
        "live_transport_stale_snapshot_ignored",
        { gameId: game.id, incomingEventSeq: nextEventSeq, currentEventSeq, changeType },
        { verboseOnly: true },
      );
    }

    if (nextEventSeq !== null) {
      lastEventSeqByGameId.set(game.id, Math.max(currentEventSeq ?? 0, nextEventSeq));
      if (!staleSnapshotIgnored) installAuthoritativeHomeCard(authoritative,nextEventSeq);
    }

    const optimistic = getOptimisticState(game.id);
    // upsertGame already recalculates non-stale projections. A stale snapshot still
    // needs the current authoritative state redecorated without accepting its data.
    if (staleSnapshotIgnored) recalculateOptimisticGame(game.id);
    if (changeType === "history_mode_changed") {
      logDiagnostic("info", "live_transport_history_mode_changed", { gameId: game.id }, { verboseOnly: true });
    }

    if (publish) { emitChange({ type: changeType, gameId: game.id }); void sendNextPendingCommand(game.id); }
    return authoritative;
  };


  const captureRecoveryIssue = (gameId, stage, error = null, commandHint = null) => {
    const optimistic = getOptimisticState(gameId);
    const authoritative = gameById.get(gameId);
    const command = commandHint ?? optimistic.pendingCommands[0] ?? optimistic.unsavedCommand;
    optimistic.incidentId = issueDiagnostics.capture(`recovery:${gameId}`, {
      ...(error ? error.diagnosticEvidence : optimistic.requestEvidence), gameId, gameLink: `${globalThis.location?.origin ?? ""}/#/game/${gameId}`,
      operation: "move_recovery", stage, code: error?.code ?? (error ? "unavailable" : "overdue"),
      commandId: command?.clientCommandId, fingerprint: command?.envelope?.fingerprint,
      receipt: command ? optimistic.outcomes.get(command.clientCommandId) ?? "unavailable" : "unavailable",
      pendingCount: optimistic.pendingCommands.length, gameplayRevision: authoritative?.gameplayRevision,
      appliedEventSeq: lastEventSeqByGameId.get(gameId), authoritativeState: authoritative?.board?.state,
      tentativeState: optimistic.derivedGame?.board?.state, action: command?.action,
      browser: globalThis.navigator?.userAgent, visibility: globalThis.document?.visibilityState, online: globalThis.navigator?.onLine,
      clientBuild: globalThis.__righeltClientBuild ?? "unavailable", retry: Math.max(optimistic.retryAttempt ?? 0, optimistic.recoveryRetryAttempt ?? 0), generation: optimistic.recoveryGeneration ?? 0, recoveryEpisodeId: optimistic.recoveryEpisodeId ?? "unavailable",
      requestRelationship: error?.diagnosticEvidence ? "failure" : "latest_observed",
      activeEpisodeRelation: optimistic.recoveryEpisodeId ? "active" : "none",
      elapsedMs: Math.max(0, Date.now() - (optimistic.recoveryStartedAt ?? (Date.parse(optimistic.pendingCommands[0]?.queuedAt) || Date.now()))),
      ...optimistic.connectionEvidence,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, mode: authoritative?.computer ? "computer" : authoritative?.selfPlayMode ? "play_both" : "multiplayer",
      deadlineMs: error?.code === "request_timeout" ? timing.requestTimeoutMs : stage.startsWith("journal") ? SYNC_TIMING.requestTimeoutMs : timing.confirmationBudgetMs,
    });
    reportRecoveryDiagnostic(gameId, 'recovery_blocked', { stage, ...(error?.diagnosticEvidence ?? {}),
      requestRelationship: error?.diagnosticEvidence ? 'failure' : 'latest_observed' });
  };
  // Read existing scalar ownership only. Remote evidence never includes the
  // board, command envelope, identity, arbitrary error text or local issue report.
  const reportRecoveryDiagnostic = (gameId, type, extra = {}) => {
    try {
      if (!active) return;
      const optimistic = getOptimisticState(gameId), game = gameById.get(gameId);
      const evidence = optimistic.requestEvidence ?? {};
      const command = optimistic.pendingCommands[0] ?? optimistic.unsavedCommand;
      const rulesChecking = Boolean(optimistic.admissionProjection || optimistic.projectionJob?.pending);
      const sharedPending = optimistic.pendingCommands.some(command => command.kind === 'shared');
      const recovering = Boolean(optimistic.connectionRecovering || optimistic.syncStatus === 'confirming' || optimistic.confirmationOverdue);
      onDiagnostic({ type, gameId, episodeId: optimistic.recoveryEpisodeId,
        requestId: evidence.requestId, requestKind: evidence.requestKind, requestPhase: evidence.requestPhase,
        requestRelationship: 'latest_observed', commandId: command?.clientCommandId,
        status: evidence.status, serverBuild: evidence.serverBuild,
        pendingCount: optimistic.pendingCommands.length, appliedEventSeq: lastEventSeqByGameId.get(gameId),
        advertisedEventSeq: optimistic.connectionEvidence?.advertisedEventSeq,
        socketGeneration: optimistic.connectionEvidence?.socketGeneration,
        gameplayRevision: game?.gameplayRevision, recoveryGeneration: optimistic.recoveryGeneration ?? 0,
        ageMs: Math.min(RECOVERY_DIAGNOSTICS.maximumAgeMs, Math.max(0, Date.now() - (optimistic.recoveryStartedAt ?? Date.now()))),
        rulesChecking, sharedPending, recovering, connectionRecovering: optimistic.connectionRecovering === true,
        storageBlocked: optimistic.storageBlocked === true, forceSnapshot: optimistic.forceSnapshot === true,
        upgradeRequired: optimistic.upgradeRequired === true, confirmationOverdue: optimistic.confirmationOverdue === true,
        sharedMutationsBlocked: Boolean(rulesChecking || optimistic.storageBlocked || recovering || optimistic.upgradeRequired || sharedPending),
        syncStatus: optimistic.syncStatus, mode: game?.computer ? 'computer' : game?.selfPlayMode ? 'play_both' : 'multiplayer',
        retry: Math.max(optimistic.retryAttempt ?? 0, optimistic.recoveryRetryAttempt ?? 0),
        connectionGeneration: optimistic.connectionRecoveryEpoch ?? 0,
        owner: 'recovery', ownerAction: type === 'recovery_completed' ? 'released' : type === 'recovery_started' ? 'acquired' : undefined,
        result: type === 'recovery_completed' ? 'resolved' : type === 'recovery_started' ? 'started' : type === 'recovery_blocked'
          ? optimistic.connectionFailed || optimistic.storageBlocked || optimistic.upgradeRequired ? 'terminal_failure' : 'blocked' : undefined,
        activeEpisodeRelation: optimistic.recoveryEpisodeId ? 'active' : 'none',
        polling: extra.reason === 'http_poll', manualRetry: extra.reason === 'manual_reconnect',
        terminalFailure: type === 'recovery_blocked' && Boolean(optimistic.connectionFailed || optimistic.storageBlocked || optimistic.upgradeRequired), ...extra });
    } catch { /* Diagnostics cannot acquire, clear or interrupt recovery authority. */ }
  };
  // Presentation may request details, but only the transport owns episode evidence.
  // Capturing does not emit a store change or mutate admission/recovery state.
  const ensureRecoveryIncident = (gameId) => {
    if (!active || !gameById.has(gameId)) return null;
    const game = getGameViewModel(gameId);
    if (!needsRecoveryAction(game)) return null;
    const optimistic = getOptimisticState(gameId);
    const report = optimistic.incidentId ? issueDiagnostics.get(optimistic.incidentId) : null;
    const existing = report && !report.resolvedAt && report.initial.gameId === gameId ? report.id : null;
    const episode = optimistic.recoveryEpisodeId;
    if (!episode || optimistic.noticePromotedEpisode === episode || report?.resolvedAt) return existing;
    captureRecoveryIssue(gameId, 'notice_promoted');
    optimistic.noticePromotedEpisode = episode;
    return optimistic.incidentId;
  };
  const journalRecoveryState = (optimistic) => {
    if (!journalRecoveryByOwner.has(optimistic)) journalRecoveryByOwner.set(optimistic, {
      reasons: new Map(), jobs: new Map(),
      automaticRecovery: null, repairPromise: null,
      identityId, authEnabled: Boolean(auth?.enabled),
      contextId: auth?.enabled ? auth.session.contextId : null,
      storageGeneration: auth?.storageGeneration ?? null,
    });
    return journalRecoveryByOwner.get(optimistic);
  };
  const currentJournalOwner = (gameId, optimistic, owner) => active
    && optimisticStateByGameId.get(gameId) === optimistic
    && journalRecoveryByOwner.get(optimistic) === owner
    && owner.identityId === identityId && owner.authEnabled === Boolean(auth?.enabled)
    && owner.contextId === (auth?.enabled ? auth.session.contextId : null)
    && owner.storageGeneration === (auth?.storageGeneration ?? null)
    && (!auth?.enabled || (auth.session.authenticated && auth.session.account?.id === identityId));
  const journalRetryDelays = () => (timing.retryDelaysMs ?? SYNC_TIMING.retryDelaysMs).slice(0, 2);
  const retireJournalRecovery = owner => {
    const job = owner.automaticRecovery;
    if (!job) return;
    clearTimeout(job.timer); job.retired = true; owner.automaticRecovery = null;
  };
  const automaticJournalRecoveryAllowed = owner => [...owner.reasons.values()].every(reason => reason.error?.code === 'journal_timeout' && reason.automaticRecoveryAllowed !== false);
  const scheduleJournalRecovery = (gameId, optimistic, owner) => {
    if (!currentJournalOwner(gameId, optimistic, owner)) return;
    const failures = [...owner.reasons.values()].filter(reason => !reason.job);
    if (!automaticJournalRecoveryAllowed(owner)) { retireJournalRecovery(owner); return; }
    if (!failures.length) return;
    const job = owner.automaticRecovery ??= { attempts: 0, timer: null, promise: null, retired: false };
    const delays = journalRetryDelays();
    if (job.retired || job.timer || job.promise || job.attempts >= delays.length) return;
    const current = () => !job.retired && owner.automaticRecovery === job && currentJournalOwner(gameId, optimistic, owner);
    job.timer = setTimeout(() => {
      job.timer = null;
      if (!current()) return;
      if (!optimistic.storageBlocked) { retireJournalRecovery(owner); return; }
      if (!automaticJournalRecoveryAllowed(owner) || ![...owner.reasons.values()].some(reason => !reason.job)) { retireJournalRecovery(owner); return; }
      job.attempts++;
      // A timeout does not prove absence. Reuse the manual recovery path:
      // validate stored intent, reconcile exact receipts and prove readback.
      // Never construct a replacement shared command when no row exists.
      const recovery = retrySaving(gameId, () => current() && automaticJournalRecoveryAllowed(owner)); job.promise = recovery;
      const settled = () => {
        if (job.promise === recovery) job.promise = null;
        if (current() && optimistic.storageBlocked) scheduleJournalRecovery(gameId, optimistic, owner);
      };
      void recovery.then(settled, settled);
    }, delays[job.attempts]);
    job.timer.unref?.();
  };
  const refreshStorageReasons = (optimistic, owner) => {
    const reasons = [...owner.reasons.values()];
    // A cleanup retry must not replace an admission/cap/hydration explanation.
    const reason = reasons.filter(entry => !entry.job).at(-1) ?? reasons.at(-1);
    optimistic.storageBlocked = reasons.length > 0 || Boolean(optimistic.unsavedCommand);
    optimistic.storageError = reason?.error ?? null;
    if (!optimistic.storageBlocked && !owner.repairPromise) retireJournalRecovery(owner);
  };
  const resolveRecoveryIfClear = (gameId, optimistic) => {
    if (optimistic.storageBlocked || optimistic.unsavedCommand || optimistic.connectionRecovering
      || optimistic.forceSnapshot || optimistic.pendingCommands.length) return;
    issueDiagnostics.resolve(`recovery:${gameId}`);
    optimistic.incidentId = null;
  };
  const cleanupKey = envelope => canonicalCommandJson([envelope.identityId, envelope.gameId, envelope.clientCommandId, envelope.fingerprint]);
  const terminalReceipt = (envelope, outcome) => isSyncCommand(envelope)
    && isCommandOutcome(outcome, envelope) && ["accepted", "rejected"].includes(outcome.outcome);
  const envelopeMatchesJournalOwner = (gameId, envelope, owner) => envelope.identityId === identityId
    && envelope.gameId === gameId
    && ((gameById.get(gameId)?.ownershipMode ?? 'legacy_guest') === 'legacy_guest'
      ? envelope.authContextId === undefined
      : owner.authEnabled && envelope.authContextId === owner.contextId);
  const currentCleanupJob = job => !job.retired && currentJournalOwner(job.gameId, job.optimistic, job.owner)
    && job.owner.jobs.get(job.key) === job;
  const retireCleanupJob = (job, { verified = false } = {}) => {
    if (job.owner.jobs.get(job.key) !== job) return;
    clearTimeout(job.timer); job.retired = true;
    job.owner.jobs.delete(job.key);
    if (verified) job.owner.reasons.delete(job.token);
  };
  const blockStorage = (gameId, error, settledCommand = null, cleanupJob = null, automaticRecoveryAllowed = true) => {
    if (!active || cleanupJob && !currentCleanupJob(cleanupJob)) return;
    const optimistic = getOptimisticState(gameId);
    const owner = journalRecoveryState(optimistic);
    if (!currentJournalOwner(gameId, optimistic, owner)) return;
    const token = cleanupJob?.token ?? Symbol('storage-failure');
    owner.reasons.set(token, { error, job: cleanupJob, automaticRecoveryAllowed });
    captureRecoveryIssue(gameId, settledCommand ? "journal_cleanup" : "journal", error, settledCommand);
    refreshStorageReasons(optimistic, owner);
    recalculateOptimisticGame(gameId);
    emitChange({ type: "journal_blocked", gameId, error });
    if (error?.code !== 'journal_timeout' || !automaticRecoveryAllowed) retireJournalRecovery(owner);
    else if (!cleanupJob) scheduleJournalRecovery(gameId, optimistic, owner);
  };
  const sameTerminalOwner = (gameId, optimistic, owner, envelope, outcome) => {
    if (!currentJournalOwner(gameId, optimistic, owner) || !envelopeMatchesJournalOwner(gameId, envelope, owner)
      || !terminalReceipt(envelope, outcome)) return false;
    const current = optimistic.outcomes.get(envelope.clientCommandId);
    return terminalReceipt(envelope, current) && canonicalCommandJson(current) === canonicalCommandJson(outcome);
  };
  const validTerminalCleanup = async (gameId, optimistic, owner, envelope, outcome) => {
    if (!sameTerminalOwner(gameId, optimistic, owner, envelope, outcome)) return false;
    if (envelope.fingerprint !== await commandFingerprint(envelope)) return false;
    return sameTerminalOwner(gameId, optimistic, owner, envelope, outcome);
  };
  const verifyCleanupAbsence = async (job, saved) => {
    // A committed journal row can become visible before its admission callback
    // registers the command in memory. Finish that existing admission before
    // deciding whether the readback contains untracked intent; never enqueue it.
    await job.optimistic.admission.catch(() => {});
    if (!currentCleanupJob(job)) return false;
    for (const envelope of saved) {
      if (!currentCleanupJob(job)) return false;
      if (!isSyncCommand(envelope) || !envelopeMatchesJournalOwner(job.gameId, envelope, job.owner)
        || envelope.fingerprint !== await commandFingerprint(envelope)) throw Object.assign(new Error("invalid_saved_command"), { code: "invalid_saved_command" });
      if (envelope.clientCommandId === job.envelope.clientCommandId) throw Object.assign(new Error("cleanup_unverified"), { code: "cleanup_unverified" });
      const tracked = job.optimistic.pendingCommands.some(command => canonicalCommandJson(command.envelope) === canonicalCommandJson(envelope));
      const known = job.optimistic.outcomes.get(envelope.clientCommandId);
      const uncertain = uncertainSharedAdmissions.get(job.optimistic)?.get(envelope.clientCommandId);
      if (!tracked && uncertain && canonicalCommandJson(uncertain.envelope) === canonicalCommandJson(envelope)) {
        // A timeout can precede a late committed transaction. This exact
        // current-owner envelope is evidence of intent, never submission
        // authority: the normal repair must read and reconcile its durable row.
        blockStorage(job.gameId, Object.assign(new Error('journal_timeout'), {code:'journal_timeout'}), null, null, uncertain.automaticRecoveryAllowed);
        continue;
      }
      if (!tracked && !await validTerminalCleanup(job.gameId, job.optimistic, job.owner, envelope, known)) {
        throw Object.assign(new Error("untracked_saved_command"), { code: "untracked_saved_command" });
      }
    }
    return currentCleanupJob(job);
  };
  const startTerminalCleanup = (gameId, command, outcome) => {
    const optimistic = getOptimisticState(gameId), owner = journalRecoveryState(optimistic);
    const envelope = clone(command.envelope), receipt = clone(outcome), key = cleanupKey(envelope);
    if (owner.jobs.has(key)) return owner.jobs.get(key);
    // Register before the first removal: a manual repair may finish while that
    // original transaction is still pending, making its late failure obsolete.
    const job = { gameId, optimistic, owner, envelope, receipt, command, key, token: Symbol('terminal-cleanup'), retries: 0, retired: false, timer: null };
    owner.jobs.set(key, job);
    const attempt = async (initial = false) => {
      try {
        if (!currentCleanupJob(job)) return;
        // Initial envelopes were fingerprinted during admission/hydration. Keep
        // that existing immediate removal ordering; retries rehash the capture.
        const valid = initial ? sameTerminalOwner(gameId, optimistic, owner, envelope, receipt)
          && canonicalCommandJson(command.envelope) === canonicalCommandJson(envelope)
          : await validTerminalCleanup(gameId, optimistic, owner, envelope, receipt);
        if (!valid) throw Object.assign(new Error("invalid_cleanup_receipt"), { code: "invalid_cleanup_receipt" });
        if (!currentCleanupJob(job)) return;
        await commandJournal.remove(envelope);
        if (!currentCleanupJob(job)) return;
        // A successful first transaction is already a proven committed delete.
        // Only recovery from a failed cleanup needs a separate readback; normal
        // commits must not manufacture blockers from unrelated bulk hydration.
        if (initial) { retireCleanupJob(job); return; }
        const saved = await commandJournal.list(identityId, gameId);
        if (!await verifyCleanupAbsence(job, saved)) return;
        const hadReason = owner.reasons.has(job.token);
        retireCleanupJob(job, { verified: true });
        if (hadReason) {
          refreshStorageReasons(optimistic, owner);
          resolveRecoveryIfClear(gameId, optimistic);
          recalculateOptimisticGame(gameId);
          emitChange({ type: "journal_cleanup_recovered", gameId });
        }
      } catch (error) {
        if (!currentCleanupJob(job)) return;
        if (["invalid_saved_command", "untracked_saved_command"].includes(error.code)) {
          // Uncertain stored intent is a separate manual/hydration blocker.
          blockStorage(gameId, error);
          retireCleanupJob(job, { verified: true });
          refreshStorageReasons(optimistic, owner);
          return;
        }
        blockStorage(gameId, error, command, job);
        const delays = journalRetryDelays();
        if (error.code === "journal_timeout" && job.retries < delays.length) {
          const delay = delays[job.retries++];
          job.timer = setTimeout(() => { job.timer = null; job.promise = attempt(); }, delay);
          job.timer.unref?.();
        }
      }
    };
    job.promise = attempt(true);
    return job;
  };
  const settleHydratedTerminalRow = async (gameId, optimistic, envelope, outcome, isCurrent) => {
    const owner = journalRecoveryState(optimistic), key = cleanupKey(envelope);
    const current = () => isCurrent() && currentJournalOwner(gameId, optimistic, owner);
    let joined = null, startedCleanup = false;
    while (current()) {
      if (!await validTerminalCleanup(gameId, optimistic, owner, envelope, outcome)) {
        if (!current()) return false;
        throw Object.assign(new Error("invalid_cleanup_receipt"), { code: "invalid_cleanup_receipt" });
      }
      if (!current()) return false;
      const cleanup = owner.jobs.get(key);
      if (cleanup && cleanup !== joined) { joined = cleanup; await cleanup.promise; }
      if (!current()) return false;
      // The captured hydration row may predate a successful receipt cleanup.
      // Prove current presence before requesting any removal of that row.
      const cleanupBeforeRead = owner.jobs.get(key);
      const saved = await commandJournal.list(identityId, gameId);
      if (!current()) return false;
      const latestCleanup = owner.jobs.get(key);
      if (latestCleanup !== cleanupBeforeRead) continue;
      if (latestCleanup && latestCleanup !== joined) continue;
      const retained = saved.find(value => value.clientCommandId === envelope.clientCommandId);
      if (!retained) {
        if (latestCleanup) {
          if (!await verifyCleanupAbsence(latestCleanup, saved)) return false;
          const hadReason = owner.reasons.has(latestCleanup.token);
          retireCleanupJob(latestCleanup, { verified: true });
          if (hadReason) {
            refreshStorageReasons(optimistic, owner);
            resolveRecoveryIfClear(gameId, optimistic);
          }
        }
        return current();
      }
      if (!isSyncCommand(retained) || retained.fingerprint !== await commandFingerprint(retained)
        || canonicalCommandJson(retained) !== canonicalCommandJson(envelope)) {
        throw Object.assign(new Error("invalid_saved_command"), { code: "invalid_saved_command" });
      }
      if (!current()) return false;
      if (owner.jobs.get(key) !== latestCleanup) continue;
      // A failed cleanup still has its own blocker and retry owner. Hydration
      // must not launch another delete or erase that owner's storage failure.
      if (latestCleanup) return true;
      if (startedCleanup) throw Object.assign(new Error("cleanup_unverified"), { code: "cleanup_unverified" });
      startedCleanup = true;
      joined = startTerminalCleanup(gameId, internalCommand(envelope), outcome);
      await joined.promise;
    }
    return false;
  };
  const settleOutcome = (gameId, outcome, notifications = null) => {
    const optimistic = getOptimisticState(gameId);
    const command = optimistic.pendingCommands.find((entry) => entry.clientCommandId === outcome?.clientCommandId);
    if (!command || !isCommandOutcome(outcome, command.envelope) || outcome.outcome === "unknown") return false;
    if (optimistic.outcomes.get(command.clientCommandId)?.outcome === "accepted") return true;
    optimistic.outcomes.set(command.clientCommandId, outcome);
    reportGameplayDiagnostic({ type:'gameplay_command_settled', gameId, commandId:command.clientCommandId,
      action:command.action, admission:'settled', result:outcome.outcome, blockReason:outcome.reason,
      pendingCount:Math.max(0, optimistic.pendingCommands.length - 1), eventSeq:outcome.eventSeq,
      gameplayRevision:outcome.gameplayRevision, recoveryEpisodeId:optimistic.recoveryEpisodeId,
      incidentId:optimistic.incidentId });
    const waiter=sharedWaiters.get(command.clientCommandId);
    if(waiter){sharedWaiters.delete(command.clientCommandId);if(outcome.outcome === "accepted")waiter.resolve();else waiter.reject(Object.assign(new Error(outcome.reason),{code:outcome.reason}));}
    optimistic.pendingCommands = optimistic.pendingCommands.filter((entry) => entry !== command);
    if (optimistic.attempt?.commandId === command.clientCommandId) {
      optimistic.attempt.controller.abort();
      optimistic.attempt = null;
      optimistic.inflightCommandId = null;
    }
    if (optimistic.budgetCommandId === command.clientCommandId || !optimistic.pendingCommands.length) clearRetryState(optimistic);
    optimistic.syncStatus = optimistic.pendingCommands.length ? optimistic.syncStatus : "ready";
    startTerminalCleanup(gameId, command, outcome);
    recalculateOptimisticGame(gameId);
    // A confirmed obsolete computer attempt is handled by its session's
    // automatic recovery, not a prompt to repeat a human move.
    const quietComputerRetry = isObsoleteComputerRejection(command.computer,outcome.reason);
    const notification = { type: outcome.outcome === "accepted" ? "authoritative_update" : command.kind === "shared" ? "shared_request_rejected" : "optimistic_rollback", gameId, clientCommandId: command.clientCommandId, computer: Boolean(command.computer), reason:outcome.reason,
      failureNotice: outcome.outcome === "rejected" && command.kind !== "shared" && !quietComputerRetry ? outcome.reason === "state_capacity_exceeded" ? "This game couldn’t save another move. Your earlier moves are safe. Please view details." : "Board changed before your move was recorded. Check it and try again." : "" };
    if (notifications) notifications.push(notification); else emitChange(notification);
    return true;
  };
  const applyLiveGameUpdate = ({ game, eventSeq = null, commandOutcome = null, baseline = false, actionContractVersion }) => {
    if (eventSeq !== null || commandOutcome) {
      if (!validSyncSnapshot(game, game?.id) || !isSyncRevision(eventSeq)
        || (commandOutcome && (!isSyncRevision(commandOutcome.eventSeq) || !isSyncRevision(commandOutcome.gameplayRevision)
          || commandOutcome.eventSeq > eventSeq || commandOutcome.gameplayRevision > game.gameplayRevision))) {
        if (game?.id && gameById.has(game.id)) {
          const optimistic = getOptimisticState(game.id);
          optimistic.syncStatus = "confirming";
          recalculateOptimisticGame(game.id);
          emitChange({ type: "invalid_snapshot", gameId: game.id });
          void reconcileGame(game.id).catch(() => {});
        }
        return null;
      }
    }
    if (actionContractVersion !== undefined) serverActionContract = actionContractVersion;
    const previousAuthoritative = game ? gameById.get(game.id) : null;
    const duplicateCurrentFrame = game && eventSeq !== null
      && lastEventSeqByGameId.get(game.id) === eventSeq
      && previousAuthoritative?.gameplayRevision === game.gameplayRevision;
    const notifications = [];
    const receiptCommand = game && commandOutcome ? getOptimisticState(game.id).pendingCommands.find(command => command.clientCommandId === commandOutcome.clientCommandId) : null;
    const receiptOwner = receiptCommand?.sharedRecoveryEpoch === undefined ? null
      : { epoch: receiptCommand.sharedRecoveryEpoch, episodeId: receiptCommand.sharedRecoveryEpisodeId,
        maintenance: isRoutineComputerRenewal(receiptCommand.envelope) };
    if (commandOutcome && game) {
      const confirming = getOptimisticState(game.id).syncStatus === "confirming";
      if (settleOutcome(game.id, commandOutcome, notifications) && confirming) incrementSyncMetric("wsConfirmedAfterHttpFail", game.id);
    }
    const result = upsertGameSnapshot({ game, eventSeq, changeType: "authoritative_update", publish: false });
    if (game && notifications.length) {
      const optimistic = getOptimisticState(game.id);
      // A socket receipt may beat (and cancel) HTTP. Finish only the recovery
      // started by this shared write, never a newer connection/snapshot repair.
      if (receiptOwner && receiptOwner.epoch === (optimistic.connectionRecoveryEpoch ?? 0)
        && receiptOwner.episodeId === optimistic.recoveryEpisodeId
        && !optimistic.pendingCommands.length && !optimistic.forceSnapshot) {
        const released = setConnectionRecovering(game.id, false);
        if (released && !optimistic.connectionRecovering && receiptOwner.maintenance && optimistic.recoveryEpisodeId === receiptOwner.episodeId) {
          optimistic.recoveryEpisodeId = null; recalculateOptimisticGame(game.id);
        }
      }
    }
    for (const notification of notifications) emitChange(notification);
    const acceptedCurrentFrame = notifications.some(notification => notification.type === "authoritative_update")
      && commandOutcome?.eventSeq === eventSeq
      && commandOutcome?.gameplayRevision === game?.gameplayRevision;
    if (game) {
      if (baseline || (!acceptedCurrentFrame && !duplicateCurrentFrame)) emitChange({ type: "authoritative_update", gameId: game.id, baseline });
      void sendNextPendingCommand(game.id);
    }
    return result;
  };

  const boundedRequest = async (url, init, controller = new AbortController(), cancelOnAbort = false, recoveryOwned = false) => {
    let timer, onAbort;
    const evidence = {}, started = Date.now();
    if (recoveryOwned) {
      const gameId = /\/games\/([^/?]+)/.exec(url)?.[1], optimistic = gameId ? getOptimisticState(gameId) : null;
      requestRecoveryOwners.set(evidence, { episodeId: optimistic?.recoveryEpisodeId ?? null,
        recoveryGeneration: optimistic?.recoveryGeneration ?? 0,
        connectionGeneration: optimistic?.connectionRecoveryEpoch ?? 0 });
    }
    try {
      return await Promise.race([
        Promise.resolve().then(() => {
          if (cancelOnAbort && controller.signal.aborted) throw Object.assign(new Error("session_changed"), { code: "session_changed" });
          return fetcher(url, { ...init, signal: controller.signal }, evidence);
        }).then(mustOk),
        new Promise((_, reject) => { timer = setTimeout(() => {
          const diagnosticEvidence = { ...evidence, durationMs: Date.now() - started };
          const error = Object.assign(new Error("request_timeout"), { code: "request_timeout", diagnosticEvidence });
          if (cancelOnAbort) reject(error); // Home cancellation must not mask its timeout.
          controller.abort();
          if (!cancelOnAbort) reject(error);
        }, timing.requestTimeoutMs); }),
        ...(cancelOnAbort ? [new Promise((_, reject) => {
          onAbort = () => reject(Object.assign(new Error("session_changed"), { code: "session_changed" }));
          controller.signal.addEventListener("abort", onAbort, { once: true });
          if (controller.signal.aborted) onAbort();
        })] : []),
      ]);
    } finally { clearTimeout(timer); if (onAbort) controller.signal.removeEventListener("abort", onAbort); }
  };

  const scheduleRetry = (gameId, retryAttempt, reconcileFirst = true, retryAfterMs = 0) => {
    if (!active) return;
    const optimistic = getOptimisticState(gameId);
    if (optimistic.upgradeRequired || optimistic.connectionFailed) return;
    if (optimistic.retryTimer) clearTimeout(optimistic.retryTimer);
    const delays = timing.retryDelaysMs;
    const delay = Math.min(5000, delays[Math.min(retryAttempt, delays.length - 1)] * (1 - timing.retryJitter + random() * timing.retryJitter * 2));
    optimistic.retryTimer = setTimeout(() => {
      optimistic.retryTimer = null;
      void sendNextPendingCommand(gameId, { retryAttempt: retryAttempt + 1, reconcileFirst });
    }, Math.max(delay, retryAfterMs));
    optimistic.retryTimer.unref?.();
  };
  const processResponse = (gameId, body, envelopes) => {
    if (body?.protocolVersion === 1) { markUpgradeRequired(gameId); throw Object.assign(new Error("upgrade_required"), { code: "upgrade_required" }); }
    if (!isReconcileResponse(body, gameId, envelopes) || (body.game !== undefined && (!validSyncSnapshot(body.game, gameId) || body.game.gameplayRevision !== body.gameplayRevision))) throw Object.assign(new Error("invalid_confirmation"), { code: "invalid_response" });
    const optimistic = getOptimisticState(gameId);
    const sharedRecoveryOwners = optimistic.pendingCommands.filter(command => command.kind === "shared" && body.commandOutcomes.some(outcome => outcome.clientCommandId === command.clientCommandId && outcome.outcome !== "unknown"))
      .map(command => command.sharedRecoveryEpoch === undefined ? null : { epoch: command.sharedRecoveryEpoch, episodeId: command.sharedRecoveryEpisodeId,
        maintenance: isRoutineComputerRenewal(command.envelope) });
    const notifications = [];
    for (const outcome of body.commandOutcomes) settleOutcome(gameId, outcome, notifications);
    if (body.game) upsertGameSnapshot({ game: body.game, eventSeq: body.eventSeq, publish: false });
    if (body.commandOutcomes.some(outcome => outcome.reason === "upgrade_required")) {
      for (const notification of notifications) emitChange(notification);
      markUpgradeRequired(gameId);
      throw Object.assign(new Error("upgrade_required"), { code: "upgrade_required" });
    }
    const settledOwner = sharedRecoveryOwners.find(owner => owner && owner.epoch === (optimistic.connectionRecoveryEpoch ?? 0)
      && owner.episodeId === optimistic.recoveryEpisodeId);
    if (!optimistic.pendingCommands.length && !optimistic.forceSnapshot && (!sharedRecoveryOwners.length || settledOwner)) {
      const released = setConnectionRecovering(gameId, false);
      if (released && !optimistic.connectionRecovering && settledOwner?.maintenance && optimistic.recoveryEpisodeId === settledOwner.episodeId) {
        optimistic.recoveryEpisodeId = null; recalculateOptimisticGame(gameId);
      }
    }
    // Publish a settled receipt together with its owned recovery state. An
    // intermediate pending=0/recovering=true frame disables legal controls.
    for (const notification of notifications) emitChange(notification);
    const acceptedCurrentFrame = notifications.some(notification => notification.type === "authoritative_update")
      && body.commandOutcomes.some(outcome => outcome.outcome === "accepted"
        && outcome.eventSeq === body.eventSeq && outcome.gameplayRevision === body.gameplayRevision);
    if (!acceptedCurrentFrame) emitChange({ type: "authoritative_update", gameId });
    void sendNextPendingCommand(gameId);
    return body;
  };
  const reconcileRequest = async (gameId, controller, isCurrent = () => true) => {
    if (!isCurrent()) return null;
    // Starting another request and consuming a valid in-flight receipt have
    // different permissions. Compatibility blocks only the former.
    if (getOptimisticState(gameId).upgradeRequired) return null;
    const recoveryEpoch = getOptimisticState(gameId).mutationRecoveryEpoch;
    const envelopes = getOptimisticState(gameId).pendingCommands.map((entry) => entry.envelope);
    const body = await boundedRequest(`/api/shell/games/${encodeURIComponent(gameId)}/reconcile`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ protocolVersion: 2, identityId, knownSnapshotEventSeq: getOptimisticState(gameId).forceSnapshot ? 0 : lastEventSeqByGameId.get(gameId) ?? 0, commands: envelopes }),
    }, controller, false, true);
    if (!isCurrent()) return null;
    const result = processResponse(gameId, body, envelopes);
    if (getOptimisticState(gameId).forceSnapshot && !body.game) throw Object.assign(new Error("snapshot_required"), { code: "invalid_response" });
    if (body.game && recoveryEpoch === getOptimisticState(gameId).mutationRecoveryEpoch && getOptimisticState(gameId).forceSnapshot) {
      getOptimisticState(gameId).forceSnapshot = false;
      if (!getOptimisticState(gameId).pendingCommands.length) setConnectionRecovering(gameId, false);
    }
    return result;
  };

  const sendNextPendingCommand = async (gameId, { retryAttempt = 0, reconcileFirst = false } = {}) => {
    if (!active) return;
    const optimistic = getOptimisticState(gameId);
    if (optimistic.upgradeRequired) return;
    if (optimistic.attempt || optimistic.retryTimer) return;
    if ((optimistic.retryNotBefore ?? 0) > Date.now()) {scheduleRetry(gameId,retryAttempt,reconcileFirst,optimistic.retryNotBefore-Date.now());return;}
    const command = optimistic.pendingCommands[0];
    if (!command) {
      const statusChanged = optimistic.syncStatus !== "ready";
      optimistic.syncStatus = "ready";
      if (statusChanged) recalculateOptimisticGame(gameId);
      return;
    }
    if (command.kind === "shared" && gameById.has(gameId) && !gameById.get(gameId).sharedReceipts) { markUpgradeRequired(gameId); return; }
    if (shouldDeferCommandSend(gameId, command)) return;
    const attempt = { commandId: command.clientCommandId, controller: new AbortController() };
    attempt.done = new Promise((resolve) => { attempt.finish = resolve; });
    optimistic.attempt = attempt;
    optimistic.inflightCommandId = command.clientCommandId;
    optimistic.retryAttempt = retryAttempt;
    // An idempotent replay is still confirmation of an unknown command. Keep
    // shared changes locked until its receipt and queued descendants settle.
    optimistic.syncStatus = reconcileFirst || retryAttempt > 0 || optimistic.syncStatus === "confirming" ? "confirming" : "applying-update";
    if (!optimistic.budgetTimer) {
      optimistic.budgetCommandId = command.clientCommandId;
      optimistic.confirmDeadlineAt = (Date.parse(command.queuedAt) || Date.now()) + timing.confirmationBudgetMs;
      optimistic.budgetTimer = setTimeout(() => {
        if (!optimistic.pendingCommands.some((entry) => entry === command)) return;
        optimistic.confirmationOverdue = true;
        captureRecoveryIssue(gameId, "confirmation_overdue");
        recalculateOptimisticGame(gameId);
        emitChange({ type: "confirmation_budget_expired", gameId, clientCommandId: command.clientCommandId });
      }, Math.max(0, optimistic.confirmDeadlineAt - Date.now()));
      optimistic.budgetTimer.unref?.();
    }
    recalculateOptimisticGame(gameId);
    try {
      if (command.kind === "shared" && !gameById.has(gameId)) {
        // Initial HTTP fallback can hydrate the journal before a socket or page
        // has supplied a snapshot. Discover support without sending saved intent.
        const snapshot = await boundedRequest(`/api/shell/games/${encodeURIComponent(gameId)}?identityId=${encodeURIComponent(identityId)}`, {
          method: "GET", cache: "no-store",
        }, attempt.controller);
        if (optimistic.attempt !== attempt || optimistic.upgradeRequired) return;
        if (snapshot.protocolVersion !== 2) { markUpgradeRequired(gameId); return; }
        if (!validSyncSnapshot(snapshot.game, gameId) || !isSyncRevision(snapshot.eventSeq)) throw Object.assign(new Error("invalid_snapshot"), { code: "invalid_response" });
        upsertGameSnapshot({ game: snapshot.game, eventSeq: snapshot.eventSeq, publish: false });
        if (!gameById.get(gameId)?.sharedReceipts) { markUpgradeRequired(gameId); return; }
      }
      if (reconcileFirst) {
        const response = await reconcileRequest(gameId, attempt.controller, () => optimistic.attempt === attempt);
        if (optimistic.attempt !== attempt || optimistic.upgradeRequired) return;
        if (!optimistic.pendingCommands.includes(command)) return;
        const own = response.commandOutcomes.find((entry) => entry.clientCommandId === command.clientCommandId);
        const current = gameById.get(gameId);
        if (!own || own.outcome !== "unknown" || own.reason === "dependency_pending" || own.reason === "legacy_evidence") throw unresolvedCommandOutcome;
        if (command.kind !== "shared") {
          if (current?.gameplayRevision !== command.envelope.expectedGameplayRevision) throw unresolvedCommandOutcome;
          // Most saved envelopes match exactly. Older snapshots may need semantic
          // resolution, which must remain off the browser thread during recovery.
          if (serializeState(current.board.state) !== serializeState(command.envelope.expectedState)) {
            const epoch = rulesEpoch;
            assertRulesContext(epoch, gameId);
            const equivalent = await rulesExecutor.equivalent(`reconcile:${gameId}`, { left: current.board.state, right: command.envelope.expectedState });
            if (!active || optimistic.attempt !== attempt || optimistic.upgradeRequired) return;
            assertRulesContext(epoch, gameId);
            if (gameById.get(gameId) !== current || !equivalent) throw unresolvedCommandOutcome;
          }
        }
      }
      if (optimistic.upgradeRequired) return;
      const body = await boundedRequest(`/api/shell/games/${encodeURIComponent(gameId)}/${command.kind === "shared" ? "shared" : command.kind === "apply" ? "apply" : "end-turn"}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(command.envelope),
      }, attempt.controller, false, true);
      if (optimistic.attempt !== attempt) return;
      processResponse(gameId, body, [command.envelope]);
      if (optimistic.pendingCommands.includes(command)) throw unresolvedCommandOutcome;
    } catch (error) {
      if (optimistic.attempt !== attempt) return;
      // A socket receipt or reconciliation response may settle this command
      // before its older HTTP attempt rejects. That obsolete request no longer
      // owns recovery and must not recreate an episode after settlement.
      if (!optimistic.pendingCommands.includes(command)) return;
      if(error.retryAfterMs)optimistic.retryNotBefore=Date.now()+error.retryAfterMs;
      const unresolved = error === unresolvedCommandOutcome;
      if (!optimistic.recoveryStartedAt) { optimistic.recoveryStartedAt = Date.parse(command.queuedAt) || Date.now(); optimistic.recoveryEpisodeId = crypto.randomUUID(); }
      if (isRoutineComputerRenewal(command.envelope) && command.sharedRecoveryEpoch === undefined) {
        command.sharedRecoveryEpoch = command.maintenanceRecoveryEpoch;
        command.sharedRecoveryEpisodeId = optimistic.recoveryEpisodeId;
      }
      if (error?.diagnosticEvidence) {
        error.diagnosticEvidence.recoveryEpisodeId = optimistic.recoveryEpisodeId;
        error.diagnosticEvidence.recoveryGeneration = optimistic.recoveryGeneration ?? 0;
        error.diagnosticEvidence.connectionGeneration = optimistic.connectionRecoveryEpoch ?? 0;
        error.diagnosticEvidence.activeEpisodeRelation = 'active';
      }
      if (!unresolved) captureRecoveryIssue(gameId, "command_confirmation", error);
      optimistic.recoveryIssue = unresolved ? null : error.code ?? (error.message === "invalid_confirmation" ? "invalid_response" : "unavailable");
      if (error.code === "upgrade_required") markUpgradeRequired(gameId);
      optimistic.syncStatus = "confirming";
      if (!unresolved) incrementSyncMetric("httpConfirmFailed", gameId);
      recalculateOptimisticGame(gameId);
      reportGameplayDiagnostic({ type:'gameplay_recovery_blocked', gameId, commandId:command.clientCommandId,
        action:command.action, admission:'blocked', result:'blocked', blockReason:error?.code ?? (unresolved ? 'sync_recovering' : 'unavailable'),
        pendingCount:optimistic.pendingCommands.length, gameplayRevision:gameById.get(gameId)?.gameplayRevision,
        recoveryEpisodeId:optimistic.recoveryEpisodeId, incidentId:optimistic.incidentId, retry:retryAttempt });
      emitChange({ type: "optimistic_confirming", gameId, clientCommandId: command.clientCommandId });
      // A stalled receipt read must not permanently gate an idempotent submission.
      // Replay only the unchanged durable envelope. The server resolves an existing
      // receipt first, then enforces authority, dependencies and expected state.
      const replayAfterReadTimeout = reconcileFirst && error.code === "request_timeout" && error.diagnosticEvidence?.requestKind === "reconcile";
      if (!optimistic.connectionFailed && !optimistic.upgradeRequired && error.code !== "session_changed" && error.code !== "invalid_credentials") scheduleRetry(gameId, retryAttempt, !replayAfterReadTimeout, error.retryAfterMs);
    } finally {
      attempt.finish();
      if (optimistic.attempt === attempt) { optimistic.attempt = null; optimistic.inflightCommandId = null; }
      if (!optimistic.pendingCommands.includes(command)) void sendNextPendingCommand(gameId);
    }
  };

  const isRoutineComputerRenewal = envelope => envelope?.kind === 'shared'
    && envelope.payload?.operation === 'computer-control'
    && envelope.payload?.values?.action === 'renew';
  const internalCommand = (envelope, { maintenanceRecoveryEpoch = 0 } = {}) => ({ envelope,
    kind: envelope.kind === "shared" ? "shared" : envelope.kind === "action" ? "apply" : "end-turn",
    clientCommandId: envelope.clientCommandId, state: clone(envelope.expectedState), action: envelope.payload.action,
    notation: envelope.payload.notation, computer: envelope.payload.computer,
    queuedAt: Number.isFinite(envelope.submittedAt) ? new Date(envelope.submittedAt).toISOString() : new Date().toISOString(),
    ...(isRoutineComputerRenewal(envelope) ? { maintenanceRecoveryEpoch } : {}),
  });
  const mayHydrateJournal = gameId => {
    if (!auth?.enabled) return true;
    const ownershipMode = gameById.get(gameId)?.ownershipMode;
    if (!ownershipMode) return false;
    return ownershipMode === 'legacy_guest'
      || auth.session.authenticated && ownershipMode === 'account_v1';
  };
  const hydrateJournalOnce = async (gameId, isCurrent) => {
    assertActive();
    if (!mayHydrateJournal(gameId)) return;
    const optimistic = getOptimisticState(gameId);
    if (optimistic.hydrated) return;
    try {
      const saved = await commandJournal.list(identityId, gameId);
      if (!isCurrent()) return;
      assertActive();
      for (const envelope of saved) {
        if (!isSyncCommand(envelope) || envelope.fingerprint !== await commandFingerprint(envelope)) throw new Error("invalid_saved_command");
        if (!isCurrent()) return;
      }
      assertActive();
      for (const envelope of saved) {
        const ownershipMode = gameById.get(gameId)?.ownershipMode;
        if (!ownershipMode && auth?.enabled) return;
        const exactOwner = envelope.identityId === identityId;
        const exactAuthority = !auth?.enabled || ownershipMode === 'legacy_guest'
          ? envelope.authContextId === undefined
          : auth?.enabled && auth.session.authenticated && envelope.authContextId === auth.session.contextId;
        if (!exactOwner || !exactAuthority) continue;
        if (!isCurrent()) return;
        const outcome = optimistic.outcomes.get(envelope.clientCommandId);
        if (outcome) {
          if (!await settleHydratedTerminalRow(gameId, optimistic, envelope, outcome, isCurrent)) return;
          continue;
        }
        if (!optimistic.pendingCommands.some((entry) => entry.clientCommandId === envelope.clientCommandId)) optimistic.pendingCommands.push(internalCommand(envelope, {
          // Connection generations are local and intentionally are not added to
          // the versioned durable envelope. A restored maintenance command owns
          // the bounded generation current at journal adoption; later socket
          // generations therefore remain fenced across reloads and old clients.
          maintenanceRecoveryEpoch: optimistic.connectionRecoveryEpoch ?? 0,
        }));
        uncertainSharedAdmissions.get(optimistic)?.delete(envelope.clientCommandId);
      }
      // Topological order; cycles/invalid chains are rejected by the server, never sent out of order.
      const ordered = [], remaining = [...optimistic.pendingCommands];
      while (remaining.length) {
        const next = remaining.findIndex((entry) => !entry.envelope.predecessor || !remaining.some((parent) => parent.clientCommandId === entry.envelope.predecessor.clientCommandId));
        if (next < 0) throw new Error("invalid_dependency_chain");
        ordered.push(...remaining.splice(next, 1));
      }
      if (!isCurrent()) return;
      optimistic.pendingCommands = ordered;
      optimistic.hydrated = true;
      if (saved.length) { optimistic.syncStatus = "confirming"; recalculateOptimisticGame(gameId); emitChange({ type: "journal_restored", gameId, clientCommandIds: ordered.map((entry) => entry.clientCommandId) }); void sendNextPendingCommand(gameId, { reconcileFirst: true }); }
    } catch (error) { if (isCurrent() && active) blockStorage(gameId, error); throw error; }
  };

  const hydrateJournal = async (gameId, isCurrent = () => true) => {
    assertActive();
    const optimistic = getOptimisticState(gameId);
    while (isCurrent() && mayHydrateJournal(gameId) && !optimistic.hydrated) {
      assertActive();
      let job = optimistic.hydrationJob;
      if (!job || !job.isCurrent()) {
        // Share the entire validation/adoption/terminal-cleanup pass. Two
        // readers of the same saved row must not independently remove it.
        job = { isCurrent: () => isCurrent() && mayHydrateJournal(gameId) };
        optimistic.hydrationJob = job;
        job.promise = Promise.resolve().then(() => hydrateJournalOnce(gameId, job.isCurrent))
          .finally(() => { if (optimistic.hydrationJob === job) optimistic.hydrationJob = null; });
      }
      try { await job.promise; }
      catch (error) {
        if (!active || !isCurrent() || job.isCurrent()) throw error;
        // A different caller's obsolete pass cannot establish this caller's
        // storage result. Re-read under its still-current recovery owner.
      }
    }
  };

  const enqueueOptimisticCommand = async ({ gameId, command, admissionGuard }) => {
    // Local preparation permission only. Never serialize this callback or reuse
    // it after journal admission: durable commands retain their original owner.
    const checkAdmission = () => {if(admissionGuard && admissionGuard()===false)throw Object.assign(Error('computer_response_budget'),{code:'computer_response_budget'});};
    const contextEpoch = rulesEpoch;
    const optimistic = getOptimisticState(gameId);
    const admission = optimistic.admission.catch(() => {}).then(async () => {
      checkAdmission();
      assertActive();
      assertRulesContext(contextEpoch, gameId);
      if (auth?.enabled && (!auth.session.authenticated)) throw Object.assign(new Error("invalid_credentials"), { code: "invalid_credentials" });
      const current = getGameViewModel(gameId);
      if (!command.computer && computerDisplays.get(gameId)?.pending) throw Object.assign(Error('playback_in_progress'),{code:'playback_in_progress'});
      if (current?.positionOnly === true || (command.computer ? current?.sharedMutationsBlocked : current?.gameplayMutationsBlocked)) {
        reportRecoveryDiagnostic(gameId, 'admission_blocked', { reason: 'sync_recovering' });
        reportGameplayDiagnostic({ type:'gameplay_action_admission', gameId, commandId:command.clientCommandId,
          action:command.action, legal:true, admission:'blocked', result:'blocked', blockReason:'sync_recovering',
          noRequestSent:true, pendingCount:optimistic.pendingCommands.length,
          gameplayRevision:gameById.get(gameId)?.gameplayRevision,
          recoveryEpisodeId:optimistic.recoveryEpisodeId, incidentId:optimistic.incidentId });
        throw Object.assign(new Error("sync_recovering"), { code: "sync_recovering" });
      }
      const isClosure = command.kind === "end-turn" || command.action?.type === "end_turn";
      if (isClosure && serverActionContract !== ACTION_CONTRACT_VERSION) {
        markUpgradeRequired(gameId);
        throw Object.assign(new Error("upgrade_required"), { code: "upgrade_required" });
      }
      const admittedRenewal = !command.computer && hasOnlySafeHumanRenewal(gameById.get(gameId), optimistic) ? clone(optimistic.pendingCommands[0].envelope) : null;
      const predecessor = optimistic.pendingCommands.at(-1)?.envelope;
      const envelope = { protocolVersion: 2, actionContractVersion: ACTION_CONTRACT_VERSION, gameId, identityId, clientCommandId: command.clientCommandId, submittedAt: Date.parse(command.queuedAt) || Date.now(),
        ...(auth?.enabled ? { authContextId: auth.session.contextId } : {}),
        kind: command.kind === "apply" ? "action" : "end_turn", payload: command.kind === "apply" ? { action: command.action, notation: command.notation, ...(command.computer ? { computer: command.computer } : {}) } : {},
        expectedState: clone(command.state ?? current.board.state), expectedGameplayRevision: predecessor ? predecessor.expectedGameplayRevision + (predecessor.kind === "shared" ? 0 : 1) : (gameById.get(gameId)?.gameplayRevision ?? 0),
        ...(command.kind === "end-turn" ? { expectedTurnIndex: current.board.state.turnIndex } : {}),
        ...(predecessor ? { predecessor: { clientCommandId: predecessor.clientCommandId, fingerprint: predecessor.fingerprint } } : {}),
      };
      envelope.fingerprint = await commandFingerprint(envelope);
      assertActive();
      assertRulesContext(contextEpoch, gameId);
      command.envelope = envelope;
      const base = gameById.get(gameId);
      const pendingIds = optimistic.pendingCommands.map(entry => entry.clientCommandId).join("|");
      const renewalSettled = () => {
        const receipt = admittedRenewal && optimistic.outcomes.get(admittedRenewal.clientCommandId);
        return Boolean(admittedRenewal && optimistic.pendingCommands.length === 0
          && isCommandOutcome(receipt, admittedRenewal) && receipt.outcome === 'accepted');
      };
      const pendingStillMatches = () => optimistic.pendingCommands.map(entry => entry.clientCommandId).join("|") === pendingIds || renewalSettled();
      const gameplayRecoveryBlocked = game => Boolean(optimistic.storageBlocked || optimistic.unsavedCommand
        || optimistic.forceSnapshot || optimistic.upgradeRequired || optimistic.confirmationOverdue || optimistic.recoveryIssue
        || optimistic.recoveryPromise || optimistic.syncStatus === 'confirming'
        || optimistic.pendingCommands.some(entry => entry.kind === 'shared') && !hasOnlySafeHumanRenewal(game, optimistic)
        || optimistic.connectionRecovering && !hasOnlySafeHumanRenewal(game, optimistic));
      rulesExecutor.cancel(`project:${gameId}`);
      optimistic.projectionJob = null;
      optimistic.admissionProjection = true;
      try {
        checkAdmission();
        let projection = await rulesExecutor.project(`admit:${gameId}`, { authoritativeGame: base, identityId, queue: [...optimistic.pendingCommands.filter(entry => entry.kind !== "shared"), command] });
        assertActive();
        assertRulesContext(contextEpoch, gameId);
        const latest = gameById.get(gameId);
        if (!sameProjectionAuthority(base, latest) || !pendingStillMatches()) {
          throw Object.assign(new Error("stale_state"), { code: "stale_state" });
        }
        if (gameplayRecoveryBlocked(latest)) {
          reportRecoveryDiagnostic(gameId, 'admission_blocked', { reason: 'sync_recovering' });
          reportGameplayDiagnostic({ type:'gameplay_action_admission', gameId, commandId:command.clientCommandId,
            action:command.action, legal:true, admission:'blocked', result:'blocked', blockReason:'sync_recovering',
            noRequestSent:true, pendingCount:optimistic.pendingCommands.length,
            gameplayRevision:latest?.gameplayRevision, recoveryEpisodeId:optimistic.recoveryEpisodeId,
            incidentId:optimistic.incidentId });
          throw Object.assign(new Error('sync_recovering'), {code:'sync_recovering'});
        }
        if (!projection.ok) return projection;
        if (latest !== base) projection = rebaseProjectedMetadata(projection, latest);
        checkAdmission();
        try { await commandJournal.admit(envelope); }
        catch (error) { optimistic.unsavedCommand = command; blockStorage(gameId, error); throw error; }
        assertActive();
        const committedBase = gameById.get(gameId);
        const contextStillCurrent = !rulesExecutor.asynchronous || rulesEpoch === contextEpoch && rulesGameId === gameId && rulesVisible;
        // Admission is durable now. Reuse completed work only across unchanged
        // authority/lineage and harmless metadata; changed authority still uses
        // normal journal recovery and must never receive a stale projection.
        const reuseProjection = contextStillCurrent && sameProjectionAuthority(latest, committedBase)
          && pendingStillMatches() && !gameplayRecoveryBlocked(committedBase);
        if (reuseProjection && committedBase !== latest) projection = rebaseProjectedMetadata(projection, committedBase);
        optimistic.pendingCommands.push(command);
        reportGameplayDiagnostic({ type:'gameplay_action_admission', gameId, commandId:envelope.clientCommandId,
          action:command.action, legal:true, admission:'admitted', result:'started',
          pendingCount:optimistic.pendingCommands.length, gameplayRevision:base?.gameplayRevision });
        if (optimistic.syncStatus !== 'confirming') optimistic.syncStatus = "applying-update";
        optimistic.admissionProjection = false;
        if (reuseProjection) {
          optimistic.projectionJob = { base: committedBase, signature: optimistic.pendingCommands.filter(entry => entry.kind !== "shared").map(entry => entry.clientCommandId).join("|"), result: projection, pending: false };
          installProjection(gameId, projection);
        } else recalculateOptimisticGame(gameId);
        emitChange({ type: "optimistic_enqueue", gameId, clientCommandId: command.clientCommandId });
        // An admitted command belongs to durable recovery, including after navigation.
        void sendNextPendingCommand(gameId);
        return { ok: true, result: projection.commandResults.get(command.clientCommandId), game: optimistic.derivedGame };
      } finally { optimistic.admissionProjection = false; }
    });
    optimistic.admission = admission;
    return admission;
  };

  const setConnectionRecovering = (gameId, recovering, evidence = {}) => {
    const optimistic = getOptimisticState(gameId);
    const {
      requireSocketAuthority = false,
      socketAuthorityProven = false,
      readOnlyFallback = false,
      episodeId = null,
      recoveryGeneration = null,
      connectionRecoveryEpoch = null,
      ...diagnosticEvidence
    } = evidence;
    if (recovering && optimistic.connectionFailed) return false;
    const wasRecovering = optimistic.connectionRecovering;
    if (recovering && requireSocketAuthority) optimistic.socketAuthorityRequired = true;
    const readOnlyFallbackSettled = !recovering && readOnlyFallback
      && optimistic.connectionRecovering && optimistic.socketAuthorityRequired
      && typeof episodeId === 'string' && episodeId === optimistic.recoveryEpisodeId
      && recoveryGeneration === optimistic.recoveryGeneration
      && connectionRecoveryEpoch === optimistic.connectionRecoveryEpoch
      && !hasGameplayRole(gameById.get(gameId))
      && !optimistic.pendingCommands.length && !optimistic.unsavedCommand && !optimistic.storageBlocked
      && !optimistic.forceSnapshot && !optimistic.connectionFailed && !optimistic.upgradeRequired;
    if (!recovering && optimistic.socketAuthorityRequired && !socketAuthorityProven && !readOnlyFallbackSettled) return false;
    if (!recovering && socketAuthorityProven) optimistic.socketAuthorityRequired = false;
    const recoveryAgeMs = Math.min(RECOVERY_DIAGNOSTICS.maximumAgeMs, Math.max(0, Date.now() - (optimistic.recoveryStartedAt ?? Date.now())));
    if (recovering && !optimistic.recoveryStartedAt) {
      optimistic.recoveryStartedAt = Date.now();
      optimistic.recoveryEpisodeId = crypto.randomUUID();
    }
    optimistic.connectionEvidence = { ...optimistic.connectionEvidence, ...diagnosticEvidence };
    if (recovering) optimistic.connectionRecoveryEpoch = (optimistic.connectionRecoveryEpoch ?? 0) + 1;
    optimistic.connectionRecovering = recovering || optimistic.forceSnapshot === true;
    if (optimistic.connectionRecovering && !wasRecovering) {
      reportRecoveryDiagnostic(gameId, 'recovery_started', diagnosticEvidence);
      if (!recoveryDiagnosticTimers.has(gameId)) {
        const timer = setTimeout(() => {
          recoveryDiagnosticTimers.delete(gameId);
          if (active && getOptimisticState(gameId).connectionRecovering) reportRecoveryDiagnostic(gameId, 'recovery_blocked', { stage: 'actionable_recovery' });
        }, timing.confirmationBudgetMs);
        timer.unref?.(); recoveryDiagnosticTimers.set(gameId, timer);
      }
    } else if (optimistic.connectionRecovering && wasRecovering && recovering) {
      reportRecoveryDiagnostic(gameId, 'health', { ...diagnosticEvidence, ownerAction: 'transferred', result: 'superseded' });
    } else if (!optimistic.connectionRecovering) {
      clearTimeout(recoveryDiagnosticTimers.get(gameId)); recoveryDiagnosticTimers.delete(gameId);
    }
    if (!optimistic.connectionRecovering && !optimistic.pendingCommands.length) {
      optimistic.syncStatus = "ready";
      optimistic.recoveryStartedAt = null; optimistic.recoveryIssue = null;
      clearTimeout(optimistic.recoveryRetryTimer); optimistic.recoveryRetryTimer = null; optimistic.recoveryRetryAttempt = 0;
      resolveRecoveryIfClear(gameId, optimistic);
    }
    if (wasRecovering && !optimistic.connectionRecovering && !optimistic.pendingCommands.length
      && !optimistic.storageBlocked && !optimistic.unsavedCommand && !optimistic.forceSnapshot
      && !optimistic.upgradeRequired && !optimistic.confirmationOverdue
      && !optimistic.admissionProjection && !optimistic.projectionJob?.pending) {
      reportRecoveryDiagnostic(gameId, 'recovery_completed', { ageMs: recoveryAgeMs });
    }
    recalculateOptimisticGame(gameId);
    emitChange({ type: "connection_recovery_changed", gameId, recovering });
    return true;
  };
  const stopConnectionRecovery = (gameId, { episodeId } = {}) => {
    const optimistic = getOptimisticState(gameId);
    const hasActiveRecovery = optimistic.connectionRecovering || optimistic.syncStatus === "confirming" || optimistic.confirmationOverdue;
    if (optimistic.connectionFailed || !hasActiveRecovery || !optimistic.recoveryEpisodeId
      || episodeId && episodeId !== optimistic.recoveryEpisodeId) return false;
    optimistic.connectionFailed = true;
    optimistic.recoveryIssue = "connection_failed";
    clearTimeout(optimistic.recoveryRetryTimer); optimistic.recoveryRetryTimer = null;
    clearTimeout(optimistic.retryTimer); optimistic.retryTimer = null;
    clearTimeout(optimistic.budgetTimer); optimistic.budgetTimer = null;
    const owner = optimistic.recoveryOwner;
    if (owner) {
      owner.superseded = true;
      owner.reject?.(Object.assign(new Error("connection_failed"), { code: "connection_failed" }));
      optimistic.recoveryOwner = null; optimistic.recoveryPromise = null;
    }
    // Retire only a safe read. An accepted or uncertain write remains under
    // its durable command and receipt ownership after the automatic budget.
    if (optimistic.attempt?.commandId === null) {
      const attempt = optimistic.attempt;
      optimistic.attempt = null;
      attempt.controller.abort(); attempt.finish();
    }
    reportRecoveryDiagnostic(gameId, 'recovery_blocked', { stage: 'connection_failed', terminalFailure: true });
    recalculateOptimisticGame(gameId);
    emitChange({ type: "connection_failed", gameId, episodeId: optimistic.recoveryEpisodeId });
    return true;
  };
  const retireColdDestinationRecovery = (gameId, { reason = "terminal_destination" } = {}) => {
    const optimistic = optimisticStateByGameId.get(gameId);
    if (!optimistic) return false;
    const terminalReason = ['auth','missing','upgrade','integrity','storage','unavailable'].includes(reason) ? reason : 'unavailable';
    // A confirmed cold destination owns no playable snapshot or durable work.
    // Retire only that safe read episode. Never let terminal presentation
    // discard a command, receipt, uncertain admission, or loaded game.
    if (gameById.has(gameId) || optimistic.pendingCommands.length || optimistic.unsavedCommand
      || optimistic.attempt && optimistic.attempt.commandId !== null) return false;
    const hasActiveRecovery = optimistic.connectionRecovering || optimistic.connectionFailed
      || optimistic.socketAuthorityRequired || optimistic.forceSnapshot || optimistic.recoveryStartedAt
      || optimistic.recoveryEpisodeId || optimistic.recoveryOwner || optimistic.recoveryPromise
      || optimistic.recoveryRetryTimer || optimistic.retryTimer || optimistic.budgetTimer || optimistic.attempt;
    // A later route-exit fallback must not publish a second completion.
    if (!hasActiveRecovery) return false;
    clearTimeout(optimistic.recoveryRetryTimer); optimistic.recoveryRetryTimer = null;
    clearTimeout(optimistic.retryTimer); optimistic.retryTimer = null;
    clearTimeout(optimistic.budgetTimer); optimistic.budgetTimer = null;
    const owner = optimistic.recoveryOwner;
    if (owner) {
      owner.superseded = true;
      owner.reject?.(Object.assign(new Error("session_changed"), { code: "session_changed" }));
      optimistic.recoveryOwner = null; optimistic.recoveryPromise = null;
    }
    if (optimistic.attempt?.commandId === null) {
      const attempt = optimistic.attempt;
      optimistic.attempt = null;
      attempt.controller.abort(); attempt.finish();
    }
    optimistic.connectionFailed = false;
    optimistic.connectionRecovering = false;
    optimistic.socketAuthorityRequired = false;
    optimistic.forceSnapshot = false;
    optimistic.syncStatus = "ready";
    optimistic.recoveryIssue = null;
    optimistic.recoveryStartedAt = null;
    optimistic.recoveryEpisodeId = null;
    optimistic.recoveryRetryAttempt = 0;
    reportRecoveryDiagnostic(gameId, 'recovery_completed', { reason: terminalReason });
    recalculateOptimisticGame(gameId);
    emitChange({ type: "connection_recovery_changed", gameId, recovering: false });
    return true;
  };
  const retryConnectionRecovery = (gameId) => {
    const optimistic = getOptimisticState(gameId);
    if (!optimistic.connectionFailed) return false;
    optimistic.connectionFailed = false;
    if (optimistic.recoveryIssue === "connection_failed") optimistic.recoveryIssue = null;
    reportRecoveryDiagnostic(gameId, 'health', { stage: 'manual_retry', manualRetry: true });
    optimistic.recoveryStartedAt = null;
    optimistic.recoveryEpisodeId = null;
    optimistic.socketAuthorityRequired = false;
    recalculateOptimisticGame(gameId);
    emitChange({ type: "connection_retry_started", gameId });
    return true;
  };
  const reconcileGame = (gameId) => {
    const optimistic = getOptimisticState(gameId);
    if (optimistic.connectionFailed) return Promise.reject(Object.assign(new Error("connection_failed"), { code: "connection_failed" }));
    if (optimistic.upgradeRequired) return Promise.reject(Object.assign(new Error("upgrade_required"), { code: "upgrade_required" }));
    if (optimistic.recoveryPromise) return optimistic.recoveryPromise;
    const owner = {}; optimistic.recoveryOwner = owner;
    const episodeId = optimistic.recoveryEpisodeId;
    const connectionRecoveryEpoch = optimistic.connectionRecoveryEpoch;
    optimistic.recoveryGeneration = (optimistic.recoveryGeneration ?? 0) + 1;
    const recoveryGeneration = optimistic.recoveryGeneration;
    clearTimeout(optimistic.recoveryRetryTimer); optimistic.recoveryRetryTimer = null;
    const current = () => active && optimistic.recoveryOwner === owner;
    let timer, reconciledCurrentRead = false;
    const work = Promise.resolve().then(async () => {
      if((optimistic.retryNotBefore??0)>Date.now())throw Object.assign(new Error("retry_delayed"),{code:"retry_delayed",retryAfterMs:optimistic.retryNotBefore-Date.now()});
      await hydrateJournal(gameId, current);
      if (!current() || optimistic.upgradeRequired) return;
      if (optimistic.attempt) await optimistic.attempt.done;
      if (!current() || optimistic.upgradeRequired) return;
      if (optimistic.retryTimer) { clearTimeout(optimistic.retryTimer); optimistic.retryTimer = null; }
      if (optimistic.pendingCommands.length) await sendNextPendingCommand(gameId, { reconcileFirst: true });
      else {
        const attempt = { commandId: null, controller: new AbortController() };
        attempt.done = new Promise(resolve => { attempt.finish = resolve; });
        optimistic.attempt = attempt;
        try { reconciledCurrentRead = Boolean(await reconcileRequest(gameId, attempt.controller, () => current() && optimistic.attempt === attempt)); }
        finally {
          const owned = optimistic.attempt === attempt;
          if (owned) optimistic.attempt = null;
          attempt.finish();
          // Admission may commit while this read occupies the send slot. Its
          // first send and processResponse's send both defer to that slot.
          // Wake only after a validated, still-current read releases it.
          if (owned && reconciledCurrentRead && current()) void sendNextPendingCommand(gameId);
        }
      }
      if (optimistic.upgradeRequired) return;
      if (current() && optimistic.forceSnapshot) throw Object.assign(new Error("snapshot_required"), { code: "invalid_response" });
      if (current() && !optimistic.pendingCommands.length) setConnectionRecovering(gameId, false,
        reconciledCurrentRead ? { readOnlyFallback: true, episodeId, recoveryGeneration, connectionRecoveryEpoch } : {});
    });
    const promise = Promise.race([work, new Promise((_, reject) => {
      owner.reject = reject;
      timer = setTimeout(() => {
        if (!current()) return;
        optimistic.recoveryOwner = null;
        if (optimistic.attempt) { optimistic.attempt.controller.abort(); optimistic.attempt.finish(); optimistic.attempt = null; optimistic.inflightCommandId = null; }
        reject(Object.assign(new Error("recovery_timeout"), { code: "recovery_timeout" }));
      }, timing.recoveryPassMs ?? SYNC_TIMING.recoveryPassMs);
    })]).catch(error => {
      if (!active || owner.superseded) throw error;
      if(error.retryAfterMs)optimistic.retryNotBefore=Date.now()+error.retryAfterMs;
      if (!optimistic.connectionFailed && optimistic.pendingCommands.length && !optimistic.retryTimer && !optimistic.upgradeRequired) scheduleRetry(gameId,optimistic.retryAttempt??0,true,error.retryAfterMs);
      if (!optimistic.connectionFailed && !optimistic.pendingCommands.length && !optimistic.upgradeRequired && error.code !== "session_changed" && error.code !== "invalid_credentials") {
        const retry = optimistic.recoveryRetryAttempt ?? 0;
        optimistic.recoveryRetryAttempt = retry + 1;
        const delay = timing.retryDelaysMs[Math.min(retry, timing.retryDelaysMs.length - 1)] * (1 - timing.retryJitter + random() * timing.retryJitter * 2);
        optimistic.recoveryRetryTimer = setTimeout(() => { optimistic.recoveryRetryTimer = null; void reconcileGame(gameId).catch(() => {}); }, Math.max(error.retryAfterMs ?? 0, Math.min(5000, delay)));
        optimistic.recoveryRetryTimer.unref?.();
      }
      captureRecoveryIssue(gameId, "reconciliation", error);
      optimistic.recoveryIssue = error.code ?? "unavailable";
      recalculateOptimisticGame(gameId); emitChange({ type: "recovery_failed", gameId, error });
      throw error;
    }).finally(() => {
      clearTimeout(timer);
      if (optimistic.recoveryPromise === promise) optimistic.recoveryPromise = null;
      if (optimistic.recoveryOwner === owner) optimistic.recoveryOwner = null;
    });
    optimistic.recoveryPromise = promise; return promise;
  };
  const finishSocketRecovery = async (gameId, { isCurrent = () => true, beforeRetire = () => {} } = {}) => {
    const current = () => active && isCurrent();
    const optimistic = getOptimisticState(gameId);
    const deferred = gate => { reportRecoveryDiagnostic(gameId, 'readiness', { gate }); return false; };
    let recoveryGeneration = optimistic.recoveryGeneration ?? 0;
    const recoveryEpoch = optimistic.connectionRecoveryEpoch;
    await hydrateJournal(gameId, current);
    if (!current()) return deferred('stale_connection');
    const admission = optimistic.admission;
    await admission.catch(() => {});
    const blocked = () => optimistic.connectionFailed || optimistic.storageBlocked || optimistic.unsavedCommand || optimistic.upgradeRequired
      || ['session_changed', 'invalid_credentials'].includes(optimistic.recoveryIssue)
      || auth?.enabled && !auth.session.authenticated;
    const sameRecovery = () => (optimistic.recoveryGeneration ?? 0) === recoveryGeneration
      && optimistic.connectionRecoveryEpoch === recoveryEpoch;
    const blockedGate = () => optimistic.connectionFailed ? 'connection_failed' : optimistic.storageBlocked || optimistic.unsavedCommand ? 'storage'
      : optimistic.upgradeRequired ? 'upgrade' : 'session';
    if (!current()) return deferred('stale_connection');
    if (!sameRecovery()) return deferred('recovery_changed');
    if (optimistic.admission !== admission) return deferred('admission_changed');
    if (blocked()) return deferred(blockedGate());
    // A snapshot is not a receipt for saved intent. Hydrate first and keep the
    // durable sender's existing ownership until every command is settled.
    if (optimistic.pendingCommands.length || optimistic.forceSnapshot) {
      const reconciliation = reconcileGame(gameId);
      recoveryGeneration = optimistic.recoveryGeneration ?? 0;
      await reconciliation;
    }
    if (!current()) return deferred('stale_connection');
    if (!sameRecovery()) return deferred('recovery_changed');
    if (blocked()) return deferred(blockedGate());
    if (optimistic.admission !== admission) return deferred('admission_changed');
    if (optimistic.pendingCommands.length) return deferred('pending_command');
    if (optimistic.forceSnapshot) return deferred('snapshot_required');
    if (optimistic.attempt?.commandId != null) return deferred('command_inflight');
    const owner = optimistic.recoveryOwner;
    const attempt = optimistic.attempt;
    if (beforeRetire() === false || !current() || optimistic.recoveryOwner !== owner
      || optimistic.attempt !== attempt || !sameRecovery()
      || blocked() || optimistic.admission !== admission || optimistic.pendingCommands.length || optimistic.forceSnapshot) return deferred('repair_changed');
    if (owner) {
      owner.superseded = true;
      owner.reject?.(Object.assign(new Error("recovery_superseded"), { code: "recovery_superseded" }));
      optimistic.recoveryOwner = null; optimistic.recoveryPromise = null;
    }
    // Only an obsolete read can be cancelled here. Accepted or uncertain writes
    // remain under the durable command journal, including their deadlines.
    if (attempt && attempt.commandId === null) {
      optimistic.attempt = null;
      attempt.controller.abort(); attempt.finish();
    }
    setConnectionRecovering(gameId, false, { socketAuthorityProven: true });
    reportRecoveryDiagnostic(gameId, 'readiness', { gate: 'ready' });
    return true;
  };

  const retrySavingOnce = async (gameId, optimistic, owner, mayRecover) => {
    const reasons = [...owner.reasons.keys()], jobs = [...owner.jobs.values()];
    const current = () => currentJournalOwner(gameId, optimistic, owner) && mayRecover();
    const assertCurrent = () => { if (!current()) throw Object.assign(new Error("session_changed"), { code: "session_changed" }); };
    try {
      assertCurrent();
      // Admission failures must not block recovery of already durable commands.
      // Reconcile other games too: their receipts may release the identity-wide cap.
      const outstanding = await commandJournal.list(identityId);
      assertCurrent();
      for (const envelope of outstanding) {
        if (!isSyncCommand(envelope) || envelope.identityId !== owner.identityId
          || (owner.authEnabled ? envelope.authContextId !== owner.contextId : envelope.authContextId !== undefined)
          || envelope.fingerprint !== await commandFingerprint(envelope)) throw new Error('invalid_saved_command');
        assertCurrent();
      }
      await Promise.allSettled([...new Set(outstanding.map((entry) => entry.gameId))].map(async pendingGameId => {
        assertCurrent(); await reconcileGame(pendingGameId); assertCurrent();
      }));
      assertCurrent();
      // Retry cleanup by exact receipt identity, retaining unresolved records.
      const saved = await commandJournal.list(identityId, gameId);
      assertCurrent();
      for (const envelope of saved) {
        if (!isSyncCommand(envelope) || envelope.identityId !== identityId || envelope.gameId !== gameId
          || (auth?.enabled ? envelope.authContextId !== owner.contextId : envelope.authContextId !== undefined)
          || envelope.fingerprint !== await commandFingerprint(envelope)) throw new Error("invalid_saved_command");
        assertCurrent();
      }
      for (const envelope of saved) {
        assertCurrent();
        const outcome = optimistic.outcomes.get(envelope.clientCommandId);
        if (!outcome) continue;
        if (!await validTerminalCleanup(gameId, optimistic, owner, envelope, outcome)) throw new Error("invalid_cleanup_receipt");
        assertCurrent();
        await commandJournal.remove(envelope);
        assertCurrent();
      }
      // A previous removal may have committed but still be waiting on its
      // callback/readback. Prove each captured job's exact key absent, then
      // retire only that job object so late failures cannot recreate its fence.
      const remaining = await commandJournal.list(identityId, gameId);
      assertCurrent();
      for (const job of jobs) {
        assertCurrent();
        if (owner.jobs.get(job.key) !== job) continue;
        if (!await validTerminalCleanup(gameId, optimistic, owner, job.envelope, job.receipt)
          || remaining.some(envelope => envelope.identityId === job.envelope.identityId && envelope.gameId === job.gameId && envelope.clientCommandId === job.envelope.clientCommandId)) throw new Error("cleanup_unverified");
        assertCurrent();
        retireCleanupJob(job, { verified: true });
      }
      if (optimistic.unsavedCommand) {
        assertCurrent();
        const command = optimistic.unsavedCommand;
        const outcome = optimistic.outcomes.get(command.clientCommandId);
        if (!outcome) {
          await commandJournal.admit(command.envelope);
          assertCurrent();
          if (!optimistic.pendingCommands.some(entry => entry.clientCommandId === command.clientCommandId)) optimistic.pendingCommands.push(command);
          optimistic.syncStatus = "confirming";
        } else if (!await validTerminalCleanup(gameId, optimistic, owner, command.envelope, outcome)) throw new Error("invalid_cleanup_receipt");
        assertCurrent();
        if (optimistic.unsavedCommand === command) optimistic.unsavedCommand = null;
      }
      optimistic.hydrated = false;
      await hydrateJournal(gameId, current);
      assertCurrent();
      for (const token of reasons) {
        const reason = owner.reasons.get(token);
        if (!reason?.job || reason.job.retired) owner.reasons.delete(token);
      }
      refreshStorageReasons(optimistic, owner);
      resolveRecoveryIfClear(gameId, optimistic);
      recalculateOptimisticGame(gameId);
      if (reasons.length && !optimistic.storageBlocked) emitChange({ type: 'journal_recovered', gameId });
      assertCurrent();
      const result = await reconcileGame(gameId);
      assertCurrent(); return result;
    } catch (error) { if (current()) blockStorage(gameId, error); throw error; }
  };
  const retrySaving = (gameId, mayRecover = () => true) => {
    const optimistic = getOptimisticState(gameId), owner = journalRecoveryState(optimistic);
    if (owner.repairPromise) return owner.repairPromise;
    const work = Promise.resolve().then(() => retrySavingOnce(gameId, optimistic, owner, mayRecover));
    owner.repairPromise = work;
    const settled = () => {
      if (owner.repairPromise !== work) return;
      owner.repairPromise = null;
      if (!optimistic.storageBlocked) retireJournalRecovery(owner);
    };
    void work.then(settled, settled);
    return work;
  };

  // Journal work belongs to durable authority, not a Home presentation batch.
  const hydrateHomeJournal = async (gamesPage = []) => {
    const session = auth?.session, context = session?.contextId, owner = identityId;
    const accountId = session?.account?.id, authenticated = session?.authenticated, storageGeneration = auth?.storageGeneration;
    const current = () => active && owner === identityId && session === auth?.session && context === auth?.session?.contextId
      && accountId === auth?.session?.account?.id && authenticated === auth?.session?.authenticated && storageGeneration === auth?.storageGeneration;
    if (!current()) return;
    try {
      const saved = await commandJournal.list(owner);
      assertActive();
      if (!current()) return;
      await Promise.all([...new Set(saved.map(command => command.gameId))].map(gameId => hydrateJournal(gameId).catch(() => {})));
    } catch (error) {
      if (current()) {
        for (const game of gamesPage) blockStorage(game.id, error);
      }
    }
  };
  const readGamesPage = async ({ section, page = 0, pageSize = 6, debug = false } = {}, controller, staged = false) => {
    const params = new URLSearchParams({ identityId, section: String(section || ""), page: String(page), pageSize: String(pageSize), debug: debug ? "1" : "0" });
    const startedRevision = homeListRevision;
    const body = await boundedRequest(`/api/shell/games?${params.toString()}`, { method: "GET", cache: "no-store" }, controller, staged);
    if (staged && (!Array.isArray(body.games) || ![body.page, body.totalGames, body.totalPages].every(value => Number.isSafeInteger(value) && value >= 0)
      || body.section !== undefined && body.section !== section || body.games.some(game => typeof game?.id !== "string" || !game.id))) {
      throw Object.assign(new Error("invalid_home_page"), { code: "invalid_home_page" });
    }
    let normalized=Array.isArray(body.games) ? body.games.map(game => normalizeStaticGameCard(game)) : [];
    if(section==='completed'){
      const key=game=>Number.isSafeInteger(game.gameplayRevision)?`${game.id}:${game.gameplayRevision}`:null;
      const missing=normalized.filter(game=>key(game)&&!completedReviewPreviewByKey.has(key(game))).slice(0,HOME_PAGE_LIMIT)
        .map(game=>({gameId:game.id,gameplayRevision:game.gameplayRevision}));
      if(missing.length){
        try{
          const previews=await boundedRequest('/api/shell/games/review-previews',{method:'POST',cache:'no-store',headers:{'content-type':'application/json'},body:JSON.stringify({identityId,items:missing})},controller,staged);
          for(const item of Array.isArray(previews.items)?previews.items:[]){
            const previewKey=Number.isSafeInteger(item?.gameplayRevision)?`${item.gameId}:${item.gameplayRevision}`:null;
            if(item?.ok===true&&previewKey&&missing.some(requested=>requested.gameId===item.gameId&&requested.gameplayRevision===item.gameplayRevision)){
              completedReviewPreviewByKey.set(previewKey,item);
              while(completedReviewPreviewByKey.size>48)completedReviewPreviewByKey.delete(completedReviewPreviewByKey.keys().next().value);
            }
          }
        }catch(error){
          if(error?.code==='session_changed'||controller?.signal?.aborted||!active)throw Object.assign(new Error('session_changed'),{code:'session_changed'});
        }
      }
      assertActive();
      normalized=normalized.map(game=>normalizeStaticGameCard({...game,reviewPreview:completedReviewPreviewByKey.get(key(game))??null}));
    }
    return { ...body, homeListChanged: startedRevision !== homeListRevision, games:normalized };
  };
  const loadGamesPage = async (options = {}) => {
    const body = await readGamesPage(options);
    for (const game of body.games) {
      const current = homeGameCardById.get(game.id);
      if (isStaleHomeEvidence(game,current)) {
        if (homeMembershipSignature(current) !== homeMembershipSignature(game)) body.homeListChanged = true;
      } else {
        if (homeMembershipSignature(current) !== homeMembershipSignature(game)) {
          homeListRevision++; recordHomeProjectionChange(current,game,'list');
        }
        homeGameCardById.set(game.id,game);
      }
    }
    const installedRevision = homeListRevision;
    // Preserve standalone pagination's eager publication and awaited hydration.
    await hydrateHomeJournal(body.games);
    return { ...body, homeListRevision, homeListChanged:body.homeListChanged || installedRevision !== homeListRevision,
      games: body.games.map(game => getHomeGameCard(game.id)) };
  };
  const createHomeRead = ({ isCurrent = () => true, retainSectionFailure = () => false } = {}) => {
    assertActive();
    if (!isCurrent()) throw Object.assign(new Error("session_changed"), { code: "session_changed" });
    activeHomeRead?.retire();
    const session = auth?.session, context = session?.contextId, owner = identityId;
    const authEnabled = auth?.enabled, storageGeneration = auth?.storageGeneration;
    const authenticated = Boolean(session?.authenticated), accountId = session?.account?.id;
    const latestCards = new Map(), cardsBySection = new Map(), controllers = new Map(), sectionFailures = new Map();
    let retired = false, pending = 0, failed = false, failure = null, stagedRevision = 0;
    const current = () => !retired && active && activeHomeRead === batch && owner === identityId
      && auth?.enabled === authEnabled && auth?.storageGeneration === storageGeneration && auth?.session === session && auth?.session?.contextId === context
      && Boolean(auth?.session?.authenticated) === authenticated && auth?.session?.account?.id === accountId && isCurrent();
    const assertCurrent = () => { if (!current()) throw Object.assign(new Error("session_changed"), { code: "session_changed" }); };
    const batch = {
      async readPage(options) {
        assertCurrent();
        const section = options?.section;
        if (sectionFailures.has(section)) throw sectionFailures.get(section);
        const controller = new AbortController(); controllers.set(controller, section); pending++;
        try {
          const body = await readGamesPage(options, controller, true);
          assertCurrent();
          if (sectionFailures.has(section)) throw sectionFailures.get(section);
          const cards = cardsBySection.get(section) ?? new Map();
          for (const game of body.games) {
            const authoritative = homeGameCardById.get(game.id), stagedCard = latestCards.get(game.id);
            const current = stagedCard && !isStaleHomeEvidence(stagedCard,authoritative) ? stagedCard : authoritative;
            if (isStaleHomeEvidence(game,current)) {
              if (homeMembershipSignature(current) !== homeMembershipSignature(game)) body.homeListChanged = true;
            } else {
              const previous = latestCards.get(game.id) ?? current;
              if (homeMembershipSignature(previous) !== homeMembershipSignature(game)) stagedRevision++;
              cards.set(game.id,game); latestCards.set(game.id,game);
            }
          }
          cardsBySection.set(section, cards);
          void hydrateHomeJournal(body.games);
          return {...body,homeListRevision:batch.getHomeListRevision()};
        } catch (error) {
          // Only the app's exhausted ordinary Home read supplies this policy.
          // Recheck every owner fence before delegating a recoverable failure.
          if (failed) throw failure;
          assertCurrent();
          if (retainSectionFailure(error)) {
            sectionFailures.set(section, error);
            cardsBySection.delete(section);
            for (const [peer, key] of controllers) if (key === section) peer.abort();
            throw error;
          }
          failed = true; failure ??= error; batch.retire(); throw failure;
        }
        finally { pending--; controllers.delete(controller); }
      },
      getHomeListRevision: () => homeListRevision + stagedRevision,
      commit() {
        assertCurrent();
        if (pending || failed) throw Object.assign(new Error("home_read_incomplete"), { code: "home_read_incomplete" });
        // No emit, await, journal work or other user callback between card and
        // section publication. The app installs its staged section map next.
        for (const cards of cardsBySection.values()) for (const [id, card] of cards) {
          const current = homeGameCardById.get(id);
          if (isStaleHomeEvidence(card,current)) continue;
          if (homeMembershipSignature(current) !== homeMembershipSignature(card)) {
            homeListRevision++; recordHomeProjectionChange(current,card,'list');
          }
          homeGameCardById.set(id,card);
        }
        batch.retire();
      },
      retire() {
        if (retired) return;
        retired = true;
        for (const controller of controllers.keys()) controller.abort();
        cardsBySection.clear();
        if (activeHomeRead === batch) activeHomeRead = null;
      },
    };
    activeHomeRead = batch;
    void hydrateHomeJournal();
    return batch;
  };

  const markUpgradeRequired = (gameId) => {
    const optimistic = getOptimisticState(gameId);
    if (optimistic.upgradeRequired) return;
    optimistic.upgradeRequired = true;
    captureRecoveryIssue(gameId, 'upgrade_required', {code:'upgrade_required'});
    clearTimeout(optimistic.retryTimer); optimistic.retryTimer = null;
    clearTimeout(optimistic.recoveryRetryTimer); optimistic.recoveryRetryTimer = null;
    recalculateOptimisticGame(gameId);
    emitChange({ type: "upgrade_required", gameId });
  };
  // Read-only display state is deliberately outside gameById, event cursors,
  // command receipts, optimistic projection and journal hydration.
  const loadGamePosition = (gameId) => {
    if (getOptimisticState(gameId).upgradeRequired) return Promise.reject(Object.assign(new Error("upgrade_required"), { code: "upgrade_required" }));
    if (gameById.has(gameId)) return Promise.resolve(getGameViewModel(gameId));
    if (positionGameId !== gameId) { positions.clear(); positionGameId = gameId; }
    if (positionFlights.has(gameId)) return positionFlights.get(gameId);
    if (positions.has(gameId)) {
      positions.set(gameId, { ...positions.get(gameId), positionLoading: true, positionError: false });
      emitChange({ type: "position_loading", gameId });
    }
    const flight = boundedRequest(`/api/shell/games/${encodeURIComponent(gameId)}/position?identityId=${encodeURIComponent(identityId)}`, { method: "GET", cache: "no-store" })
      .then(body => {
        assertActive();
        if (body.projection !== POSITION_PROJECTION || body.protocolVersion !== 2 || body.game?.positionOnly !== true
          || !validGameShape(body.game, gameId) || !isSyncRevision(body.eventSeq)) throw new Error("invalid_position");
        if (positionGameId === gameId && !gameById.has(gameId) && positionFlights.get(gameId) === flight) {
          positions.set(gameId, { ...body.game, positionEventSeq: body.eventSeq, positionLoading: true, positionError: false });
          emitChange({ type: "position_loaded", gameId });
        }
        return getGameViewModel(gameId);
      }).finally(() => { if (positionFlights.get(gameId) === flight) positionFlights.delete(gameId); });
    positionFlights.set(gameId, flight);
    return flight;
  };
  const loadCompleteGame = async (gameId, options = {}) => {
    const positionFlight = options.positionFirst ? loadGamePosition(gameId).catch(() => null) : Promise.resolve(null);
    try {
      const game = await loadGame(gameId, options);
      if (!game || game.positionOnly) throw Object.assign(new Error("stale_snapshot"), { code: "stale_snapshot" });
      return game;
    }
    catch (error) {
      await positionFlight;
      if (active && !gameById.has(gameId) && positions.has(gameId)) {
        positions.set(gameId, { ...positions.get(gameId), positionLoading: false, positionError: true });
        emitChange({ type: "position_failed", gameId });
      }
      throw error;
    }
  };
  const loadGame = async (gameId, { openAsViewer = false } = {}) => {
    // Route/reload hydration supersedes an unresolved personal History read.
    // Its request may finish, but the retired owner can no longer replace the
    // newly hydrated authoritative view.
    if(historyLoads.delete(gameId)){
      recalculateOptimisticGame(gameId);
      emitChange({type:'history_loading',gameId});
    }
    const loadIdentity = identityId, loadSession = auth?.session, loadContext = loadSession?.contextId;
    const loadAuthEnabled = auth?.enabled, loadAuthenticated = loadSession?.authenticated;
    const loadStorageGeneration = auth?.storageGeneration;
    const loadAccountId = loadSession?.account?.id;
    if (getOptimisticState(gameId).upgradeRequired) throw Object.assign(new Error("upgrade_required"), { code: "upgrade_required" });
    // A fresh route already opened its socket. Its bounded initial snapshot owns recovery;
    // only fall back to HTTP after that generation has been retired by the connection owner.
    if (!openAsViewer && !lastEventSeqByGameId.get(gameId)) {
      const socketOwned = await Promise.resolve(beforeReconcile(gameId, { initialLoad: true })).catch(() => false);
      if (socketOwned?.upgradeRequired === true || getOptimisticState(gameId).upgradeRequired) {
        markUpgradeRequired(gameId);
        throw Object.assign(new Error("upgrade_required"), { code: "upgrade_required" });
      }
      if (lastEventSeqByGameId.get(gameId) && gameById.has(gameId)) {
        await hydrateJournal(gameId).catch(() => {});
        return getGameViewModel(gameId);
      }
      if (socketOwned) {
        const recovery = getOptimisticState(gameId);
        let generation, connectionEpoch;
        try {
          const reconciliation = reconcileGame(gameId);
          generation = recovery.recoveryGeneration; connectionEpoch = recovery.connectionRecoveryEpoch;
          await reconciliation;
          // Reconciliation can be the first source of authoritative ownership
          // on a cold start. Adopt the exact saved commands under that owner
          // before exposing the recovered board as actionable.
          await hydrateJournal(gameId).catch(() => {});
          const recovered = getGameViewModel(gameId);
          if (!recovered) throw new Error("invalid_snapshot");
          return recovered;
        } catch (error) {
          // A ready replacement socket may retire this exact read. It is not
          // a receipt for a write or permission to use an old/partial snapshot.
          const sameOwner = active && identityId === loadIdentity && auth?.enabled === loadAuthEnabled
            && auth?.storageGeneration === loadStorageGeneration && auth?.session === loadSession
            && auth?.session?.contextId === loadContext && auth?.session?.account?.id === loadAccountId
            && auth?.session?.authenticated === loadAuthenticated
            && (!loadAuthEnabled || auth?.session?.authenticated === true);
          const replacement = gameById.get(gameId);
          if (error?.code === "recovery_superseded" && sameOwner && getOptimisticState(gameId) === recovery
            && recovery.recoveryGeneration === generation && recovery.connectionRecoveryEpoch === connectionEpoch
            && !recovery.connectionRecovering && !recovery.recoveryOwner && !recovery.recoveryPromise
            && !recovery.storageBlocked && !recovery.unsavedCommand && !recovery.upgradeRequired
            && !recovery.forceSnapshot && !recovery.pendingCommands.length && recovery.attempt?.commandId == null
            && !["session_changed", "invalid_credentials"].includes(recovery.recoveryIssue)
            && validSyncSnapshot(replacement, gameId) && isSyncRevision(lastEventSeqByGameId.get(gameId))) {
            const current = getGameViewModel(gameId);
            if (current && !current.positionOnly) return current;
          }
          // Retain bounded protocol discovery until terminal-protocol recovery
          // supplies its replacement. A read never decides a command outcome.
          if (error.status !== 404 && error.status !== 405) throw error;
        }
      }
    }
    // A current socket can discover incompatibility while legacy discovery is awaiting reconciliation.
    if (getOptimisticState(gameId).upgradeRequired) throw Object.assign(new Error("upgrade_required"), { code: "upgrade_required" });
    const body = await boundedRequest(
      `/api/shell/games/${encodeURIComponent(gameId)}?identityId=${encodeURIComponent(identityId)}${
        openAsViewer ? "&openAsViewer=1" : ""
      }`,
      {
        method: "GET",
        cache: "no-store",
      },
    );
    if (body.protocolVersion !== 2) { markUpgradeRequired(gameId); throw Object.assign(new Error("upgrade_required"), { code: "upgrade_required" }); }
    if (!validSyncSnapshot(body.game, gameId) || !isSyncRevision(body.eventSeq)) throw new Error("invalid_snapshot");
    upsertGameSnapshot({ game: body.game, eventSeq: body.eventSeq, changeType: "history_mode_changed" });
    // Storage failure blocks shared changes, not access to the authoritative board/history.
    await hydrateJournal(gameId).catch(() => {});
    return getGameViewModel(gameId);
  };

  const decisionRequest = async (gameId, endpoint, values = {}) => {
    const requester=endpoint === "computer-control" ? boundedSharedRequest.bind(null,gameId) : boundedRequest;
    const body = await requester(`/api/shell/games/${encodeURIComponent(gameId)}/${endpoint}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identityId, ...values }),
    });
    if (body.game) upsertGameSnapshot({ game: body.game, eventSeq: body.eventSeq });
    return body;
  };

  const createGame = async ({ selfPlayMode = false, gameId = null, creatorSide = "p1", computer, computerModelId = CURRENT_COMPUTER_MODEL.id } = {}) => {
    const response = await fetcher("/api/shell/games", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identityId, selfPlayMode, gameId, creatorSide, computer, ...(computer ? {computerModelId} : {}) }),
    });
    const body = await mustOk(response);
    return upsertGame(body.game);
  };

  const importScenario = async ({ scenario, targetGameId = null, sourceGameId = null } = {}) => {
    const response = await fetcher("/api/shell/scenarios/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identityId, scenario, targetGameId, sourceGameId }),
    });
    const body = await mustOk(response);
    if (body.game) {
      upsertGameSnapshot({ game: body.game, eventSeq: body.eventSeq });
    }
    return body;
  };

  const launchHistoryBranch = async ({
    gameId = null,
    sourceGameId,
    sourceMoveIndex,
    sourceDecisionId = null,
    sourceGameplayRevision = null,
    creatorSide = "p1",
    computer,
    computerModelId = CURRENT_COMPUTER_MODEL.id,
    scenario,
    initialSelectionAction,
    participantCopyMode,
    selfPlayMode = false,
  } = {}) => {
    const response = await fetcher("/api/shell/history/branch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        identityId,
        gameId,
        sourceGameId,
        sourceMoveIndex,
        sourceDecisionId, sourceGameplayRevision, creatorSide, computer, ...(computer ? {computerModelId} : {}),
        scenario,
        initialSelectionAction,
        participantCopyMode,
        selfPlayMode,
      }),
    });
    const body = await mustOk(response);
    if (body.game) {
      upsertGameSnapshot({ game: body.game, eventSeq: body.eventSeq });
    }
    return body;
  };

  const resolveInvite = async (inviteToken) => {
    return boundedRequest(`/api/shell/invites/${encodeURIComponent(inviteToken)}`, {
      method: "GET",
      cache: "no-store",
    });
  };

  const joinGame = async ({ gameId, mode, inviteFromRole = null, inviteToken = null }) => {
    if (mode !== "viewer") assertSharedMutationAllowed(gameId);
    const response = await fetcher(`/api/shell/games/${encodeURIComponent(gameId)}/join`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identityId, mode, inviteFromRole, inviteToken }),
    });
    const body = await mustOk(response);
    return { ...body, game: upsertGameSnapshot({ game: body.game, eventSeq: body.eventSeq }) };
  };

  const playAsBothPlayers = async ({ gameId }) => {
    assertSharedMutationAllowed(gameId);
    const body = await boundedSharedRequest(gameId, `/api/shell/games/${encodeURIComponent(gameId)}/play-as-both`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identityId }),
    });
    return { ...body, game: upsertGameSnapshot({ game: body.game, eventSeq: body.eventSeq }) };
  };

  const approvePendingRequest = async ({ gameId, requesterIdentityId }) => {
    assertSharedMutationAllowed(gameId);
    const body = await boundedSharedRequest(gameId, `/api/shell/games/${encodeURIComponent(gameId)}/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identityId, requesterIdentityId }),
    });
    return { ...body, game: upsertGameSnapshot({ game: body.game, eventSeq: body.eventSeq }) };
  };

  // Compatibility convenience for callers that ask for the first legal move.
  // It uses exactly the same durable action path, never an unjournaled /moves write.
  const addMove = async ({ gameId, notation }) => {
    const current = await loadGame(gameId);
    const action = listLegalActions(resolveToStability(current.board.state, { artifactMode: "full" }))[0];
    if (!action) throw new Error("no_legal_actions");
    const submitted = await applyGameAction({ gameId, state: current.board.state, action, notation });
    if (!submitted.accepted) throw new Error(submitted.validation?.code ?? "invalid_action");
    return new Promise((resolve, reject) => {
      let unsubscribe = () => {};
      const check = () => {
        const outcome = getOptimisticState(gameId).outcomes.get(submitted.clientCommandId);
        if (!outcome) return;
        unsubscribe();
        if (outcome.outcome === "rejected") { reject(Object.assign(new Error(outcome.reason), { code: outcome.reason })); return; }
        // Receipts settle before their snapshot is applied in the same response turn.
        queueMicrotask(() => { const game = getGameViewModel(gameId); resolve({ ok: true, accepted: true, game, clientCommandId: submitted.clientCommandId, move: game.moves.find((entry) => entry.clientCommandId === submitted.clientCommandId) }); });
      };
      unsubscribe = subscribe(check);
      check();
    });
  };

  const loadGameLegalActions = async ({ gameId, state }) => {
    const response = await fetcher(`/api/shell/games/${encodeURIComponent(gameId)}/legal`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identityId, state }),
    });
    const body = await mustOk(response);
    if (body.game) {
      upsertGameSnapshot({ game: body.game, eventSeq: body.eventSeq });
    }
    return body;
  };

  const loadGamePieceMoves = async ({ gameId, state, pieceId }) => {
    const response = await fetcher(`/api/shell/games/${encodeURIComponent(gameId)}/piece-moves`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identityId, state, pieceId }),
    });
    const body = await mustOk(response);
    if (body.game) {
      upsertGameSnapshot({ game: body.game, eventSeq: body.eventSeq });
    }
    return body;
  };

  const applyGameAction = async ({ gameId, state, action, notation, computer, admissionGuard }) => {
    const command = {
      kind: "apply",
      clientCommandId: createClientCommandId({ gameId, identityId, random }),
      action: clone(action),
      ...(computer ? { computer: clone(computer) } : {}),
      state: clone(state),
      notation: notation ?? defaultNotationForAction(action),
      queuedAt: new Date().toISOString(),
    };
    const optimistic = await enqueueOptimisticCommand({ gameId, command, admissionGuard });
    if (!optimistic.ok) {
      return {
        ok: true,
        accepted: false,
        validation: optimistic.validation ?? { ok: false, code: optimistic.error || "invalid_action" },
        state,
        legalActions: getGameViewModel(gameId)?.legalActions ?? [],
      };
    }

    return {
      ok: true,
      accepted: true,
      clientCommandId: command.clientCommandId,
      ...(optimistic.result ?? {}),
      game: optimistic.game,
    };
  };

  const endTurn = async ({ gameId }) => {
    const current = getGameViewModel(gameId);
    // An ordinary action may already have opened the next empty turn. Preserve
    // that semantic refusal without admitting a command or treating the prior
    // player's lack of turn permission as connection recovery.
    if (active && (!auth?.enabled || auth.session.authenticated) && gameById.has(gameId)
      && current?.positionOnly !== true && current?.board?.state?.outcome?.status === "ongoing"
      && current?.currentTurn?.status === "active" && current.currentTurn.moveIndexes?.length === 0
      && !current?.board?.state?.continuation) {
      throw Object.assign(new Error("turn_has_no_moves"), { code: "turn_has_no_moves" });
    }
    const command = {
      kind: "end-turn",
      clientCommandId: createClientCommandId({ gameId, identityId, random }),
      queuedAt: new Date().toISOString(),
    };
    const optimistic = await enqueueOptimisticCommand({ gameId, command });
    if (!optimistic.ok) {
      const error = new Error(optimistic.error || "turn_has_no_moves");
      error.code = optimistic.error || "turn_has_no_moves";
      throw error;
    }

    return {
      ok: true,
      clientCommandId: command.clientCommandId,
      turn: optimistic.game?.currentTurn ?? current?.currentTurn ?? null,
      ...(optimistic.result ?? {}),
      game: optimistic.game,
    };
  };

  const historyKey = (gameId, revision, moveId) => `${gameId}:${revision}:${moveId}`;
  const HISTORY_READ_CONCURRENCY = 4;
  const historyReadError = code => Object.assign(new Error(code),{code});
  const runHistoryReadQueue = () => {
    while(active && activeHistoryReads<HISTORY_READ_CONCURRENCY && historyReadQueue.length){
      const flight=historyReadQueue.shift();
      if(flight.settled)continue;
      if(!flight.consumers.size){flight.settled=true;historyRequests.delete(flight.key);flight.reject(historyReadError('history_superseded'));continue;}
      flight.started=true;activeHistoryReads+=1;
      boundedRequest(flight.url,flight.init,flight.controller,true).then(flight.transform).then(flight.resolve,flight.reject).finally(()=>{
        flight.settled=true;activeHistoryReads-=1;if(historyRequests.get(flight.key)===flight)historyRequests.delete(flight.key);runHistoryReadQueue();
      });
    }
  };
  const optionalHistoryRead = ({key,url,init,consumer,transform=body=>body}) => {
    const existing=historyRequests.get(key);
    if(existing){existing.consumers.add(consumer);return existing.promise;}
    const flight={key,url,init,transform,controller:new AbortController(),consumers:new Set([consumer]),started:false,settled:false,resolve:null,reject:null,promise:null};
    flight.promise=new Promise((resolve,reject)=>{flight.resolve=resolve;flight.reject=reject;});
    historyRequests.set(key,flight);historyReadQueue.push(flight);runHistoryReadQueue();return flight.promise;
  };
  const retireHistoryConsumer = (consumer,code='history_superseded') => {
    if(!consumer)return;
    for(const flight of historyRequests.values()){
      if(!flight.consumers.delete(consumer)||flight.consumers.size||flight.settled)continue;
      if(flight.started){historyRequests.delete(flight.key);flight.controller.abort();}
      else {flight.settled=true;historyRequests.delete(flight.key);flight.reject(historyReadError(code));}
    }
    runHistoryReadQueue();
  };
  const retireHistoryLoad = gameId => {
    const owner=historyLoads.get(gameId);
    if(owner)retireHistoryConsumer(owner);
    historyLoads.delete(gameId);
  };
  const loadHistoricalMove = (gameId, revision, moveId, consumer = {}, requireUndoEligibility = false) => {
    const key = historyKey(gameId, revision, moveId);
    if (historyCache.has(key) && (!requireUndoEligibility || completedUndoEligibility.has(key))) return Promise.resolve(clone(historyCache.get(key)));
    return optionalHistoryRead({key:`snapshot:${key}`,consumer,url:`/api/shell/games/${encodeURIComponent(gameId)}/decision-snapshot`,init:{
      method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({identityId,decisionId:moveId,gameplayRevision:revision}),
    },transform:body => {
      const move = body.move;
      if (body.gameId !== gameId || body.gameplayRevision !== revision || move?.moveId !== moveId || !move.snapshot || !Array.isArray(move.snapshot.pieces) || !["P1","P2"].includes(move.snapshot.sideToMove)) throw new Error("invalid_history_snapshot");
      historyCache.set(key,clone(move));
      const proof = body.undoEligibility;
      if (active && proof?.gameId === gameId && proof.decisionId === moveId && proof.gameplayRevision === revision
        && typeof proof.eligible === "boolean") completedUndoEligibility.set(key, clone(proof));
      while(historyCache.size > SYNC_LIMITS.historyCacheEntries) {
        const oldest = historyCache.keys().next().value;
        historyCache.delete(oldest); completedUndoEligibility.delete(oldest);
      }
      return move;
    }});
  };
  const applyHistorySelection = (gameId, game, moves, selected) => {
    historyIntentByGameId.set(gameId, { moveId: historyMoveKey(selected), clientCommandId: selected.clientCommandId, order: moves.map(historyMoveKey), position: moves.findIndex(move => historyMoveKey(move) === historyMoveKey(selected)), frozen: clone(selected), contextMoves: (game.historyTurnMoves ?? game.historyContextMoves)?.some(move=>move.moveId===selected.moveId) ? game.historyTurnMoves ?? game.historyContextMoves : null, revision: game.gameplayRevision });
    retireHistoryLoad(gameId);
    recalculateOptimisticGame(gameId);
    emitChange({ type:"history_mode_changed",gameId });
  };
  const selectHistoryMove = ({ gameId, moveIndex, moveId = null }) => {
    const game = getGameViewModel(gameId);
    const moves = [...(game?.moves ?? []), ...(game?.pendingMoves ?? [])];
    const frozen = moveId ? (game.historyTurnMoves ?? game.historyContextMoves)?.find(move=>move.moveId===moveId) : null;
    const summary = frozen ?? moves.find(move => moveId ? move.moveId === moveId : move.index === moveIndex);
    if (!summary) throw new Error("move_not_found");
    const selected = summary.snapshot ? summary : historyCache.get(historyKey(gameId,game.gameplayRevision,summary.moveId));
    const requireUndoEligibility = isCompletedGame(game) && !summary.importedFrom && !summary.undone;
    const proofAvailable = completedUndoEligibility.has(historyKey(gameId, game.gameplayRevision, summary.moveId));
    if (selected && (!requireUndoEligibility || proofAvailable)) applyHistorySelection(gameId,frozen ? {...game,gameplayRevision:game.inspectedAtRevision} : game,moves,selected);
    else {
      const previousOwner=historyLoads.get(gameId);
      const owner = {loading:true,index:moveIndex,error:null};historyLoads.set(gameId,owner);
      recalculateOptimisticGame(gameId);emitChange({type:"history_loading",gameId});
      const request=loadHistoricalMove(gameId,game.gameplayRevision,summary.moveId,owner,requireUndoEligibility);
      retireHistoryConsumer(previousOwner);
      return request.then(move=>{
        if (!active || historyLoads.get(gameId) !== owner) return getGameViewModel(gameId);
        const current = getGameViewModel(gameId);
        if (current.gameplayRevision !== game.gameplayRevision) throw new Error("history_changed");
        applyHistorySelection(gameId,current,[...current.moves,...(current.pendingMoves??[])],move);
        return getGameViewModel(gameId);
      }).catch(error=>{
        if (!active || historyLoads.get(gameId) !== owner) return getGameViewModel(gameId);
        owner.loading=false;owner.error=error.code??error.message;
        recalculateOptimisticGame(gameId);emitChange({type:"history_load_failed",gameId});
        return getGameViewModel(gameId);
      });
    }
    return getGameViewModel(gameId);
  };

  // Read-only presentation hydration. It never changes personal History intent,
  // live authority, or the command queue. Archive records are revision-fenced.
  const loadTurnMoves = async ({gameId, turnIndex, revision = getGameViewModel(gameId)?.gameplayRevision, isCurrent = () => true, consumer = {}}) => {
    try {
      let summaries = (gameById.get(gameId)?.moves ?? getGameViewModel(gameId)?.moves ?? []).filter(move=>move.turnIndex===turnIndex && !move.undone);
      let archived = false;
      if (!summaries.length || summaries[0].turnMoveIndex > 0) {
        archived = true;
        let entries = [], cursor = null;
        do {
          const archiveKey=`archive:${gameId}:${revision}:${JSON.stringify(cursor)}`;
          const page=await optionalHistoryRead({key:archiveKey,consumer,url:`/api/shell/games/${encodeURIComponent(gameId)}/decision-history`,init:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identityId,cursor})}});
          if (!active || !isCurrent()) throw new Error('history_superseded');
          entries.push(...page.items);cursor=page.nextCursor;
        } while(cursor);
        summaries=activeDecisionLineage(entries).filter(move=>move.turnIndex===turnIndex);
      }
      if (!summaries.length) throw new Error('turn_not_found');
      const moves=await Promise.all(summaries.map(move=>!archived && move.snapshot ? clone(move) : loadHistoricalMove(gameId,revision,move.moveId,consumer)));
      if (!active || !isCurrent()) throw new Error('history_superseded');
      if (getGameViewModel(gameId)?.gameplayRevision!==revision) throw new Error('history_changed');
      return moves;
    } finally { retireHistoryConsumer(consumer); }
  };

  const selectHistoryTurn = async ({gameId, turnIndex}) => {
    const game=getGameViewModel(gameId),revision=game.gameplayRevision;
    const first=game.moves?.find(move=>move.turnIndex===turnIndex && !move.undone);
    const previousOwner=historyLoads.get(gameId);
    const owner={loading:true,index:first?.index ?? 0,error:null,turnIndex};
    historyLoads.set(gameId,owner);
    recalculateOptimisticGame(gameId);emitChange({type:'history_loading',gameId});
    const load=loadTurnMoves({gameId,turnIndex,revision,consumer:owner,isCurrent:()=>historyLoads.get(gameId)===owner});
    retireHistoryConsumer(previousOwner);
    try {
      const moves=await load;
      if (!active || historyLoads.get(gameId)!==owner) return;
      historyIntentByGameId.set(gameId,{turn:{index:turnIndex,moves},revision});
      historyLoads.delete(gameId);recalculateOptimisticGame(gameId);emitChange({type:'history_mode_changed',gameId});
    } catch(error) {
      if (!active || historyLoads.get(gameId)!==owner) return;
      owner.loading=false;owner.error=error.message;
      recalculateOptimisticGame(gameId);emitChange({type:'history_load_failed',gameId});
    }
    return getGameViewModel(gameId);
  };

  const captureHistoryView = ({ gameId }) => {
    if (!active) return null;
    const intent = historyIntentByGameId.get(gameId);
    const prior = intent ? historyCheckpointByIntent.get(intent) : liveHistoryCheckpoints.get(gameId);
    if (prior) return prior;
    const checkpoint = Object.freeze({});
    historyCheckpointData.set(checkpoint, { gameId, intent: clone(intent ?? { moveId: null }) });
    if (intent) historyCheckpointByIntent.set(intent, checkpoint);
    else liveHistoryCheckpoints.set(gameId, checkpoint);
    return checkpoint;
  };
  const restoreHistoryView = ({ gameId, checkpoint }) => {
    const saved = checkpoint && historyCheckpointData.get(checkpoint);
    if (!active || !saved || saved.gameId !== gameId) return false;
    retireHistoryLoad(gameId);
    historyIntentByGameId.set(gameId, clone(saved.intent));
    recalculateOptimisticGame(gameId);
    emitChange({ type: "history_mode_changed", gameId });
    return true;
  };

  const returnToLive = ({ gameId }) => {
    retireHistoryLoad(gameId);
    historyIntentByGameId.set(gameId, { moveId: null });
    recalculateOptimisticGame(gameId);
    emitChange({ type: "history_mode_changed", gameId });
    return getGameViewModel(gameId);
  };
  const assertSharedMutationAllowed = (gameId) => {
    if (getGameViewModel(gameId)?.sharedMutationsBlocked) throw Object.assign(new Error("sync_recovering"), { code: "sync_recovering" });
  };

  const recoverUncertainMutation = async (gameId) => {
    const optimistic = getOptimisticState(gameId);
    if (optimistic.mutationRecovery) return;
    optimistic.mutationRecovery = true;
    try {
      await reconcileGame(gameId);
      if (optimistic.forceSnapshot) throw new Error("snapshot_required");
      setConnectionRecovering(gameId, false);
    } catch { /* reconcileGame owns the next attempt, including uncertain shared writes. */
    } finally { optimistic.mutationRecovery = false; }
  };

  const journalSharedRequest = async (gameId, url, init) => {
    const optimistic=getOptimisticState(gameId);
    const admitted=optimistic.admission.catch(()=>{}).then(async()=>{
      assertSharedMutationAllowed(gameId);
      if(optimistic.pendingCommands.length)throw Object.assign(new Error("sync_recovering"),{code:"sync_recovering"});
      const current=gameById.get(gameId);
      const envelope={protocolVersion:2,gameId,identityId,clientCommandId:createClientCommandId({gameId,identityId,random}),submittedAt:Date.now(),kind:"shared",
        ...(auth?.enabled?{authContextId:auth.session.contextId}:{}),payload:{operation:url.split("/").at(-1),values:JSON.parse(init.body)},expectedState:clone(current.board.state),expectedGameplayRevision:current.gameplayRevision};
      envelope.fingerprint=await commandFingerprint(envelope);
      try{await commandJournal.admit(envelope);}catch(error){
        // Readable storage cannot prove a missing user stop/switch intent was
        // fulfilled. Only maintenance lease acquisition/renewal may self-recover.
        const automaticRecoveryAllowed=envelope.payload.operation==='computer-control'&&['acquire','renew'].includes(envelope.payload.values?.action);
        if(error?.code==='journal_timeout') {
          let uncertain=uncertainSharedAdmissions.get(optimistic);
          if(!uncertain){uncertain=new Map();uncertainSharedAdmissions.set(optimistic,uncertain);}
          uncertain.set(envelope.clientCommandId,{envelope:clone(envelope),automaticRecoveryAllowed});
        }
        blockStorage(gameId,error,null,null,automaticRecoveryAllowed);throw error;
      }
      assertActive();
      const completion=new Promise((resolve,reject)=>sharedWaiters.set(envelope.clientCommandId,{resolve,reject}));
      const pending = internalCommand(envelope);
      optimistic.pendingCommands.push(pending);
      // A routine lease renewal is serialized and durably receipt-owned, but it
      // does not mean the transport connection is recovering. If its outcome
      // becomes uncertain, the sender's existing error path establishes the
      // recovery episode at that point. Other shared mutations keep their
      // established recovery ownership until their receipt settles.
      if (isRoutineComputerRenewal(envelope)) {
        pending.maintenanceRecoveryEpoch = optimistic.connectionRecoveryEpoch ?? 0;
        // Renewal stays out of transport recovery, but its serialized shared
        // mutation still changes the rendered admission boundary. Publish that
        // projection so only the session that owns the lease work may keep an
        // explicit Undo available while unrelated callers remain blocked.
        recalculateOptimisticGame(gameId);
        emitChange({ type: "maintenance_projection_changed", gameId, clientCommandId: envelope.clientCommandId });
      } else {
        pending.sharedRecoveryEpoch = (optimistic.connectionRecoveryEpoch ?? 0) + 1;
        setConnectionRecovering(gameId,true);
        pending.sharedRecoveryEpoch = optimistic.connectionRecoveryEpoch;
        pending.sharedRecoveryEpisodeId = optimistic.recoveryEpisodeId;
      }
      void sendNextPendingCommand(gameId);
      return {completion};
    });
    optimistic.admission=admitted;
    const {completion}=await admitted;await completion;
    return {ok:true,game:clone(gameById.get(gameId)),eventSeq:lastEventSeqByGameId.get(gameId)};
  };
  const boundedSharedRequest = async (gameId, url, init) => {
    if(gameById.get(gameId)?.sharedReceipts && SHARED_OPERATIONS.includes(url.split("/").at(-1)))return journalSharedRequest(gameId,url,init);

    try {
      const body = await boundedRequest(url, init);
      if (!validSyncSnapshot(body.game, gameId) || !isSyncRevision(body.eventSeq)) throw Object.assign(new Error("invalid_confirmation"), { code: "invalid_response" });
      return body;
    }
    catch (error) {
      if (!error.body) {
        getOptimisticState(gameId).mutationRecoveryEpoch = (getOptimisticState(gameId).mutationRecoveryEpoch ?? 0) + 1;
        getOptimisticState(gameId).forceSnapshot = true;
        setConnectionRecovering(gameId, true);
        void recoverUncertainMutation(gameId);
        throw Object.assign(new Error("The response was lost. Checking the current game before you continue."), { code: "delivery_unknown", cause: error });
      }
      throw error;
    }
  };

  const requestRevertToMove = async ({ gameId, targetMoveId, requestId = null }) => {
    assertSharedMutationAllowed(gameId);
    const body = await boundedSharedRequest(gameId, `/api/shell/games/${encodeURIComponent(gameId)}/revert-request`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identityId, targetMoveId, requestId }),
    });
    logDiagnostic("info", "live_transport_revert_requested", { gameId, targetMoveId }, { verboseOnly: true });
    upsertGameSnapshot({ game: body.game, eventSeq: body.eventSeq, changeType: "history_mode_changed" });
    return getGameViewModel(gameId);
  };

  const approveRevertRequest = async ({ gameId, requestId }) => {
    assertSharedMutationAllowed(gameId);
    const body = await boundedSharedRequest(gameId, `/api/shell/games/${encodeURIComponent(gameId)}/revert-approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identityId, requestId }),
    });
    logDiagnostic("info", "live_transport_revert_approved", { gameId, requestId }, { verboseOnly: true });
    upsertGameSnapshot({ game: body.game, eventSeq: body.eventSeq, changeType: "history_mode_changed" });
    return getGameViewModel(gameId);
  };

  const rejectRevertRequest = async ({ gameId, requestId }) => {
    assertSharedMutationAllowed(gameId);
    const body = await boundedSharedRequest(gameId, `/api/shell/games/${encodeURIComponent(gameId)}/revert-reject`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identityId, requestId }),
    });
    logDiagnostic("info", "live_transport_revert_rejected", { gameId, requestId }, { verboseOnly: true });
    upsertGameSnapshot({ game: body.game, eventSeq: body.eventSeq, changeType: "history_mode_changed" });
    return getGameViewModel(gameId);
  };

  const rescindRevertRequest = async ({ gameId, requestId }) => {
    assertSharedMutationAllowed(gameId);
    const body = await boundedSharedRequest(gameId, `/api/shell/games/${encodeURIComponent(gameId)}/revert-rescind`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identityId, requestId }),
    });
    logDiagnostic("info", "live_transport_revert_rescinded", { gameId, requestId }, { verboseOnly: true });
    upsertGameSnapshot({ game: body.game, eventSeq: body.eventSeq, changeType: "history_mode_changed" });
    return getGameViewModel(gameId);
  };

  const setParticipantConnected = async ({ gameId, role, connected }) => {
    void gameId;
    void role;
    void connected;
    throw new Error("presence_http_removed");
  };

  const listGames = () => games.map((game) => getGameViewModel(game.id)).filter(Boolean);
  const getHomeGameCard = (gameId) => {
    const card = homeGameCardById.get(gameId);
    if (!card) return null;
    const optimistic = getOptimisticState(gameId);
    const next = clone(card);
    if (optimistic.pendingCommands.length) {
      next.syncStatus = optimistic.syncStatus;
      next.pendingPreviewSnapshot = clone(optimistic.derivedGame?.liveCurrentSnapshot ?? optimistic.derivedGame?.board?.state ?? null);
    }
    if (optimistic.storageBlocked || optimistic.connectionRecovering) next.syncStatus = "confirming";
    return next;
  };

  const getGameViewModel = (gameId) => {
    const optimistic = getOptimisticState(gameId);
    if (!optimistic.derivedGame) {
      recalculateOptimisticGame(gameId);
    }
    if (!optimistic.derivedGame) {
      const position = clone(positions.get(gameId) ?? null);
      if (!position) return null;
      applyHistoryIntent(position, historyIntentByGameId.get(gameId), identityId);
      return { ...position, canRecordMove: false, canEndTurn: false, canUndoLastMove: false, sharedMutationsBlocked: true, gameplayMutationsBlocked: true,
        historyLoading: clone(historyLoads.get(gameId) ?? null) };

    }
    // Browser suspension can advance deadlines before scheduled callbacks run.
    // Refresh time-dependent safety flags even when the board projection is cached.
    let game = decorateGameWithSync(optimistic.derivedGame, gameId);
    const display=computerDisplays.get(gameId);
    if(display?.pending){
      const shown=display.game;
      const fields=['moves','turns','currentTurn'];
      for(const key of fields)if(shown?.[key]!==undefined)game[key]=clone(shown[key]);
      if(!game.inHistoryMode&&shown?.board?.state){
        game.board={...game.board,state:clone(shown.board.state)};
        game.currentSnapshot=clone(shown.board.state);game.liveCurrentSnapshot=clone(shown.board.state);
      }
      game.confirmedPlayback={playing:!display.error,error:display.error??null,retrying:Boolean(display.retrying),canRetry:Boolean(display.canRetry)};
      game.canRecordMove=false;game.canEndTurn=false;
    }
    if (auth?.enabled && (!auth.session.authenticated || game.ownershipMode === "legacy_guest")) {
      return { ...game, canRecordMove:false,canEndTurn:false,canPlayAsBothPlayers:false,canUndoLastMove:false,canInvite:false,inviteToken:null,
        ...(!auth.session.authenticated ? {legalActions:[]} : {}) };
    }
    return game;
  };

  const getIdentityId = () => identityId;
  const getLastEventSeq = (gameId) => lastEventSeqByGameId.get(gameId) ?? 0;
  const getSyncMetrics = () => clone(syncMetrics);
  const flushPendingCommands = (gameId) => {
    void sendNextPendingCommand(gameId);
  };
  const discardPendingCommands = (gameId, { notice = "" } = {}) => {
    clearOptimisticQueue(gameId, {
      notice,
      syncStatus: "ready",
      changeType: "optimistic_queue_cleared",
    });
  };

  const setRulesActiveGame = (gameId, visible = rulesVisible) => {
    if (rulesGameId === gameId && rulesVisible === visible) return;
    rulesGameId = gameId; rulesVisible = visible; rulesEpoch++;
    rulesExecutor.cancelAll();
    for (const optimistic of optimisticStateByGameId.values()) optimistic.projectionJob = null;
    if (gameId) recalculateOptimisticGame(gameId);
  };
  const onRulesVisibility = () => setRulesActiveGame(rulesGameId, !document.hidden);
  const onRulesPageHide = () => setRulesActiveGame(rulesGameId, false);
  const onRulesPageShow = () => setRulesActiveGame(rulesGameId, !globalThis.document?.hidden);
  globalThis.document?.addEventListener?.("visibilitychange", onRulesVisibility);
  globalThis.window?.addEventListener?.("pagehide", onRulesPageHide);
  globalThis.window?.addEventListener?.("pageshow", onRulesPageShow);

  return {
    setRulesActiveGame,
    loadGamesPage,
    createHomeRead,
    loadGame: loadCompleteGame,
    loadGamePosition,
    resolveInvite,
    createGame,
    computerControl: (gameId, values) => decisionRequest(gameId, 'computer-control', values),
    decisionHistory: (gameId, cursor) => decisionRequest(gameId, 'decision-history', { cursor }),
    additionalHistory: (gameId, values) => decisionRequest(gameId, 'decision-history', { ...values, mode:'additional' }),
    decisionNotes: (gameId, values) => decisionRequest(gameId, 'decision-notes', values),
    decisionAttempt: (gameId, values) => decisionRequest(gameId, 'decision-attempt', values),
    decisionAttempts: (gameId, kind, cursor) => decisionRequest(gameId, 'decision-attempts', { kind, cursor }),
    importScenario,
    launchHistoryBranch,
    joinGame,
    playAsBothPlayers,
    approvePendingRequest,
    addMove,
    loadGameLegalActions,
    loadGamePieceMoves,
    reconcileGame,
    ensureRecoveryIncident,
    getRecoveryDiagnosticContext: gameId => {
      const optimistic = optimisticStateByGameId.get(gameId);
      const episodeId = optimistic?.recoveryEpisodeId;
      const recovering = Boolean(optimistic?.connectionRecovering || optimistic?.syncStatus === 'confirming' || optimistic?.confirmationOverdue);
      return { episodeId, activeEpisodeRelation: episodeId && recovering ? 'active' : 'none' };
    },
    finishSocketRecovery,
    setConnectionRecovering,
    stopConnectionRecovery,
    retireColdDestinationRecovery,
    retryConnectionRecovery,
    prepareSafeReconnect(gameId) {
      const optimistic = getOptimisticState(gameId);
      optimistic.forceSnapshot = true;
      optimistic.mutationRecoveryEpoch = (optimistic.mutationRecoveryEpoch ?? 0) + 1;
      if (optimistic.recoveryOwner) {
        optimistic.recoveryOwner.superseded = true;
        optimistic.recoveryOwner.reject?.(Object.assign(new Error("recovery_superseded"), { code: "recovery_superseded" }));
        optimistic.recoveryOwner = null; optimistic.recoveryPromise = null;
      }
      clearTimeout(optimistic.recoveryRetryTimer); optimistic.recoveryRetryTimer = null;
      clearTimeout(optimistic.retryTimer); optimistic.retryTimer = null;
      if (optimistic.attempt) {
        optimistic.attempt.controller.abort(); optimistic.attempt.finish(); optimistic.attempt = null; optimistic.inflightCommandId = null;
      }
      setConnectionRecovering(gameId, true, { requireSocketAuthority: true });
    },
    retrySaving,
    getCommandOutcome: (gameId, commandId) => getOptimisticState(gameId).outcomes.get(commandId) ?? null,
    applyGameAction,
    endTurn,
    inspectDecision: ({ gameId, entry }) => {
      const game = getGameViewModel(gameId);
      const frozen = clone(entry.move ?? { moveId: entry.id, snapshot: entry.state, selectionSnapshot: entry.state });
      historyIntentByGameId.set(gameId, { moveId: frozen.moveId, frozen, revision: game.gameplayRevision });
      recalculateOptimisticGame(gameId); emitChange({ type: 'history_mode_changed', gameId });
      return getGameViewModel(gameId);
    },
    selectHistoryMove,
    selectHistoryTurn,
    loadTurnMoves,
    captureHistoryView,
    restoreHistoryView,
    returnToLive,
    requestRevertToMove,
    approveRevertRequest,
    rejectRevertRequest,
    rescindRevertRequest,
    setParticipantConnected,
    applyLiveGameUpdate,
    getLastEventSeq,
    getSyncMetrics,
    flushPendingCommands,
    discardPendingCommands,
    listGames,
    getHomeGameCard,
    getHomeListRevision: () => homeListRevision,
    getGameViewModel,
    getUndoRenewalAdmission,
    isUpgradeRequired: (gameId) => getOptimisticState(gameId).upgradeRequired === true,
    markUpgradeRequired,
    readDecisionMove: (gameId,revision,moveId) => loadHistoricalMove(gameId,revision,moveId),
    setComputerDisplay: (gameId,display) => {
      if(display?.pending)computerDisplays.set(gameId,clone(display));else computerDisplays.delete(gameId);
      emitChange({type:'computer_display',gameId});
    },
    getAuthoritativeGame: (gameId) => clone(gameById.get(gameId) ?? null),
    applyGamePreview: (gameId,game) => {getOptimisticState(gameId).externalPreview=game?clone(game):null;recalculateOptimisticGame(gameId);emitChange({type:"local_preview",gameId});},
    getIdentityId,
    subscribe,
    unsubscribe,
    retire() {
      active = false;
      for(const flight of historyRequests.values()){
        if(flight.settled)continue;
        if(flight.started)flight.controller.abort();
        else {flight.settled=true;flight.reject(historyReadError('session_changed'));}
      }
      historyRequests.clear();historyReadQueue.length=0;
      for (const timer of recoveryDiagnosticTimers.values()) clearTimeout(timer);
      recoveryDiagnosticTimers.clear();
      activeHomeRead?.retire();
      positions.clear(); positionFlights.clear();
      computerDisplays.clear();
      rulesExecutor.cancelAll();
      globalThis.document?.removeEventListener?.("visibilitychange", onRulesVisibility);
      globalThis.window?.removeEventListener?.("pagehide", onRulesPageHide);
      globalThis.window?.removeEventListener?.("pageshow", onRulesPageShow);
      historyLoads.clear();historyCache.clear();completedUndoEligibility.clear();liveHistoryCheckpoints.clear();
      completedReviewPreviewByKey.clear();
      for(const waiter of sharedWaiters.values())waiter.reject(Object.assign(new Error("session_changed"),{code:"session_changed"}));
      sharedWaiters.clear();
      listeners.clear();
      for (const optimistic of optimisticStateByGameId.values()) {
        const journalOwner = journalRecoveryByOwner.get(optimistic);
        if (journalOwner) {
          retireJournalRecovery(journalOwner);
          for (const job of [...journalOwner.jobs.values()]) retireCleanupJob(job);
        }
        clearTimeout(optimistic.retryTimer); clearTimeout(optimistic.recoveryRetryTimer); clearTimeout(optimistic.mutationRecoveryTimer); clearTimeout(optimistic.budgetTimer);
        optimistic.recoveryOwner?.reject?.(Object.assign(new Error("session_changed"), { code: "session_changed" }));
        optimistic.recoveryOwner = null;
        optimistic.attempt?.finish?.();
        optimistic.attempt?.controller?.abort();
        optimistic.attempt = null;
        optimistic.pendingCommands = [];
        optimistic.unsavedCommand = null;
      }
      void Promise.resolve(commandJournal.close?.()).catch(() => {});
    },
  };
};
