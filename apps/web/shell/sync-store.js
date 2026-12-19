import {isObsoleteComputerRejection} from './computer-recovery.js';
import { requiresUndoApproval } from '../generated/packages/shared-types/src/undo-policy.js';
import { CURRENT_COMPUTER_MODEL, createComputerControl } from '../generated/packages/shared-types/src/computer-play.js';
import { IDENTITY_KEY } from "./persistence.js";
import { STORAGE_GENERATION_HEADER, STORAGE_GENERATION_QUERY } from "../generated/packages/shared-types/src/storage-policy.js";
import { AUTH_PROTOCOL_VERSION, AUTH_PROTOCOL_HEADER, AUTH_REQUEST_HEADER, SESSION_CONTEXT_HEADER } from '../generated/packages/shared-types/src/auth-policy.js';
import { createInitialState, listLegalActions, resolveToStability } from "../generated/packages/game-engine/src/index.js";
import { buildLocalApiWsHost, isLocalDevHost } from "../local-dev-ports.js";
import { createLiveTransportStore, validSyncSnapshot } from "./live-transport.js";
import { createOperationManager } from "./operation-manager.js";
import {createRecoveryEpisodeClock} from './recovery-episode-clock.js';

import { LIVE_HISTORY, SYNC_PROTOCOL_VERSION, SYNC_TIMING, isSyncRevision } from "../generated/packages/shared-types/src/sync-protocol.js";

const PENDING_LOCAL_GAMES_KEY = "righelt.pendingLocalGames";
const WS_RECONNECT_BASE_MS = SYNC_TIMING.retryDelaysMs[0];
const WS_RECONNECT_MAX_MS = SYNC_TIMING.retryDelaysMs.at(-1);
const HEARTBEAT_MS = SYNC_TIMING.heartbeatIntervalMs;
const VISIBILITY_SUSPEND_GRACE_MS = 5_000;

const isAuthoritativeSyncEvent = (payload) =>
  payload?.game &&
  (payload?.type === "state_sync" ||
    payload?.type === "event_appended" ||
    payload?.type === "presence_changed" ||
    payload?.type === "join_request_created" ||
    payload?.type === "join_request_resolved");

const createOperationError = (message, code = "operation_failed") => {
  const error = new Error(message);
  error.code = code;
  return error;
};

const createGameIdMismatchError = (operationLabel, expectedGameId, actualGameId) =>
  createOperationError(
    `${operationLabel} returned an unexpected game id. Expected ${expectedGameId} but received ${actualGameId}.`,
    "game_id_mismatch",
  );

const GAME_CREATION_FAILED_BANNER = "We couldn’t start your game. Head home and try again.";
const ROLLBACK_FAILURE_PREFIX = "rollback:";

const clone = (value) => structuredClone(value);

const getLocalFailureMessage = (game) =>
  typeof game?.localFailureMessage === "string" ? game.localFailureMessage.trim() : "";

const isFailedLocalStub = (game) => Boolean(game && getLocalFailureMessage(game));

const getRollbackFailureId = (gameId) => `${ROLLBACK_FAILURE_PREFIX}${gameId}`;
const getRollbackFailureGameId = (operationId) =>
  typeof operationId === "string" && operationId.startsWith(ROLLBACK_FAILURE_PREFIX)
    ? operationId.slice(ROLLBACK_FAILURE_PREFIX.length) || null
    : null;

const createRollbackFailureHandle = (game, failureNotice = "") => {
  const error = createOperationError(failureNotice || "The operation could not be completed.", "authoritative_rollback");
  const committed = Promise.resolve(game);
  return {
    id: getRollbackFailureId(game.id),
    gameId: game.id,
    status: "failed",
    result: game,
    committed,
    error,
  };
};

// History hydration is a fenced read, not an optimistic mutation. Its handle
// gives selection choreography one settlement promise without influencing the
// mutation manager's local-game hydration shortcut.
const createReadSettlementHandle = ({id,gameId,read,pendingResult}) => {
  if(!read?.then){
    const committed=Promise.resolve(read);
    return {id,gameId,status:'committed',result:read,committed,error:null};
  }
  const handle={id,gameId,status:'pending',result:pendingResult,committed:null,error:null};
  handle.committed=Promise.resolve(read).then(value=>{
    handle.status='committed';handle.result=value;return value;
  },error=>{
    handle.status='failed';handle.error=error;throw error;
  });
  return handle;
};

const createSessionId = () => {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `session-${Math.random().toString(16).slice(2)}-${Date.now()}`;
};

const createWsUrl = ({ identityId, gameId, sessionId, lastEventSeq, auth }) => {
  const protocol = window.location.protocol === "https:" ? "wss" : "ws";
  const params = new URLSearchParams({
    identityId,
    sessionId,
    lastEventSeq: String(lastEventSeq ?? 0),
    protocolVersion: "2",
    [LIVE_HISTORY.socketQuery]: LIVE_HISTORY.snapshotValue,
  });
  if (auth?.storageGeneration) params.set(STORAGE_GENERATION_QUERY, auth.storageGeneration);
  if (auth?.enabled) { params.set("authProtocolVersion", String(AUTH_PROTOCOL_VERSION)); params.set("sessionContext", auth.session.contextId || ""); }
  const host = window.location.protocol !== "https:" && isLocalDevHost(window.location.hostname) ? buildLocalApiWsHost(window.location.port) : window.location.host;
  return `${protocol}://${host}/api/shell/games/${encodeURIComponent(gameId)}/ws?${params.toString()}`;
};

const createPresenceUrl = (gameId) => {
  const origin = window.location.origin ?? `${window.location.protocol}//${window.location.host}`;
  return `${origin}/api/shell/games/${encodeURIComponent(gameId)}/presence`;
};

export const createLiveSyncClient = ({
  identityId,
  auth = null,
  onAuthLost = () => {},
  presenceFetcher = globalThis.fetch,
  getLastEventSeq = () => 0,
  onEvent,
  onError = () => {},
  onStatus = () => {},
  onMetric = () => {},
  reconnectBaseMs = WS_RECONNECT_BASE_MS,
  reconnectMaxMs = WS_RECONNECT_MAX_MS,
  heartbeatMs = HEARTBEAT_MS,
  inboundTimeoutMs = SYNC_TIMING.inboundTimeoutMs,
  initialSnapshotTimeoutMs = SYNC_TIMING.requestTimeoutMs,
  onRecovery = () => {},
  onReconcile = async () => {},
  onReady = async () => {},
  onUnsupportedProtocol = () => {},
  degradedPollMs = SYNC_TIMING.degradedPollMs,
  degradedSlowPollMs = SYNC_TIMING.degradedSlowPollMs,
  degradedSlowAfterMs = SYNC_TIMING.degradedSlowAfterMs,
  visibilitySuspendGraceMs = VISIBILITY_SUSPEND_GRACE_MS,
}) => {
  let retired = false;
  const sockets = new Map();
  const reconnectTimers = new Map();
  const heartbeatTimers = new Map();
  const reconnectAttemptsByGameId = new Map();
  const lastEventSeqByGameId = new Map();
  const sessionIdByGameId = new Map();
  const desiredGameIds = new Set();
  const closeReasonBySocket = new Map();
  const generations = new Map();
  const connectionState = new Map();
  const repairOwners = new Map();
  const repairVersions = new Map();
  const unsupportedProtocols = new Map();
  const httpRecoveredGames = new Set();
  const pollTimers = new Map();
  const degradedStartedAt = new Map();
  const reconnectGates = new Map();
  const advertisedEventSeqByGameId = new Map();
  const stoppedRecoveryGameIds = new Set();
  let visibilitySuspendTimer = null;
  let suspendedForInvisibility = false;

  const reportError = error => { try { onError(error); } catch { /* Error reporting is observational. */ } };

  const recordMetric = (type, extra = {}) => {
    try { onMetric({
      type,
      identityId,
      activeSocketCount: sockets.size,
      desiredSocketCount: desiredGameIds.size,
      ...extra,
    }); } catch { /* Diagnostic consumers cannot interrupt connection ownership. */ }
  };

  const isDocumentHidden = () =>
    typeof document !== "undefined" && (document.hidden === true || document.visibilityState === "hidden");

  // Reachability comes from requests; navigator.onLine is only a hint.
  const shouldKeepConnectionsActive = () => !retired && !isDocumentHidden();

  const clearReconnect = (gameId) => {
    const timer = reconnectTimers.get(gameId) ?? null;
    if (timer) {
      clearTimeout(timer);
      reconnectTimers.delete(gameId);
    }
  };

  const clearHeartbeat = (gameId) => {
    const timer = heartbeatTimers.get(gameId) ?? null;
    if (timer) {
      clearInterval(timer);
      heartbeatTimers.delete(gameId);
    }
  };

  const sendPresenceHint = (gameId, type, { preferBeacon = false } = {}) => {
    if (!gameId || retired) {
      return;
    }
    const lastEventSeq = lastEventSeqByGameId.get(gameId) ?? 0;
    const payload = JSON.stringify({
      identityId,
      sessionId: sessionIdByGameId.get(gameId) ?? "",
      status: type,
      lastEventSeq,
    });
    const socket = sockets.get(gameId) ?? null;
    if (socket && socket.readyState === 1) {
      try {
        socket.send(JSON.stringify({ type, identityId, sessionId: sessionIdByGameId.get(gameId) ?? "", lastEventSeq }));
        recordMetric("presence_signal_sent", { gameId, signal: type, transport: "websocket" });
      } catch {
        // ignore
      }
    }
    if (!preferBeacon && socket?.readyState === 1) {
      return;
    }
    try {
      if (!auth?.enabled && typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
        const sent = navigator.sendBeacon(createPresenceUrl(gameId), new Blob([payload], { type: "application/json" }));
        recordMetric("presence_signal_sent", { gameId, signal: type, transport: sent ? "beacon" : "beacon_failed" });
        if (sent) {
          return;
        }
      }
    } catch {
      // ignore
    }
    if (typeof presenceFetcher === "function") {
      void presenceFetcher(createPresenceUrl(gameId), {
        method: "POST",
        headers: { "content-type": "application/json", ...(auth?.storageGeneration ? { [STORAGE_GENERATION_HEADER]: auth.storageGeneration } : {}), ...(auth?.enabled ? {[AUTH_REQUEST_HEADER]:"1",[AUTH_PROTOCOL_HEADER]:String(AUTH_PROTOCOL_VERSION),[SESSION_CONTEXT_HEADER]:auth.session.contextId || ""} : {}) },
        body: payload,
        keepalive: true,
      }).catch(() => {});
      recordMetric("presence_signal_sent", { gameId, signal: type, transport: "fetch_keepalive" });
    }
  };

  const cleanupSocket = (gameId, { closeReason = "intentional_disconnect", emitDisconnected = false, initialResult } = {}) => {
    clearHeartbeat(gameId);
    const socket = sockets.get(gameId) ?? null;
    if (!socket) {
      if (emitDisconnected) {
        onStatus({ state: "disconnected", gameId, reconnectAttempts: reconnectAttemptsByGameId.get(gameId) ?? 0 });
      }
      return;
    }
    if (closeReason.startsWith("intentional_suspend:") || closeReason === "network_offline" || closeReason === "pagehide") onRecovery({ gameId, reason: closeReason, socketGeneration: generations.get(gameId), advertisedEventSeq: advertisedEventSeqByGameId.get(gameId) ?? 0 });
    if (closeReason.startsWith("intentional_suspend:")) {
      sendPresenceHint(gameId, "inactive");
    } else if (closeReason === "intentional_disconnect") {
      sendPresenceHint(gameId, "disconnecting");
    } else if (closeReason === "network_offline" || closeReason === "pagehide") {
      sendPresenceHint(gameId, "disconnecting", { preferBeacon: true });
    }
    sockets.delete(gameId);
    generations.set(gameId, (generations.get(gameId) ?? 0) + 1);
    const connection = connectionState.get(gameId);
    if (connection) { clearTimeout(connection.initialTimer); clearTimeout(connection.watchdog); connection.resolveInitial(initialResult); connectionState.delete(gameId); }
    closeReasonBySocket.set(socket, closeReason);
    try {
      socket.close();
    } catch {
      // ignore
    }
    if (closeReason.startsWith("intentional_suspend:")) onStatus({ state: "suspended", gameId, reconnectAttempts: reconnectAttemptsByGameId.get(gameId) ?? 0 });
    if (emitDisconnected) {
      onStatus({ state: "disconnected", gameId, reconnectAttempts: reconnectAttemptsByGameId.get(gameId) ?? 0 });
    }
  };

  const sendHeartbeat = (gameId) => {
    const socket = sockets.get(gameId) ?? null;
    if (!socket || socket.readyState !== 1 || !shouldKeepConnectionsActive()) {
      return;
    }
    const lastEventSeq = lastEventSeqByGameId.get(gameId) ?? 0;
    try {
      socket.send(
        JSON.stringify({
          type: "heartbeat",
          identityId,
          sessionId: sessionIdByGameId.get(gameId) ?? "",
          lastEventSeq,
        }),
      );
      recordMetric("heartbeat_sent", { gameId, lastEventSeq });
    } catch {
      // ignore
    }
  };

  const clearPoll = (gameId) => { clearTimeout(pollTimers.get(gameId)); pollTimers.delete(gameId); };
  const schedulePoll = (gameId) => {
    if (stoppedRecoveryGameIds.has(gameId)) return;
    if (pollTimers.has(gameId)) return;
    if (!desiredGameIds.has(gameId) || !shouldKeepConnectionsActive() || connectionState.get(gameId)?.initialDone) return;
    if (!degradedStartedAt.has(gameId)) degradedStartedAt.set(gameId, Date.now());
    const delay = Date.now() - degradedStartedAt.get(gameId) >= degradedSlowAfterMs ? degradedSlowPollMs : degradedPollMs;
    const timer = setTimeout(() => {
      pollTimers.delete(gameId);
      if (shouldKeepConnectionsActive() && desiredGameIds.has(gameId)) void repair(gameId, "http_poll");
    }, delay);
    timer.unref?.(); pollTimers.set(gameId, timer);
  };

  const resumeDesiredConnections = (reason) => {
    if (!shouldKeepConnectionsActive()) {
      return;
    }
    suspendedForInvisibility = false;
    for (const gameId of desiredGameIds) {
      if (stoppedRecoveryGameIds.has(gameId)) continue;
      void repair(gameId, reason);
    }
  };

  const suspendConnections = (reason = "hidden_tab") => {
    if (suspendedForInvisibility) {
      return;
    }
    suspendedForInvisibility = true;
    for (const gameId of pollTimers.keys()) clearPoll(gameId);
    for (const gameId of [...sockets.keys()]) {
      cleanupSocket(gameId, { closeReason: `intentional_suspend:${reason}` });
    }
    recordMetric("connections_suspended", { reason });
  };

  const clearVisibilitySuspend = () => {
    if (visibilitySuspendTimer) {
      clearTimeout(visibilitySuspendTimer);
      visibilitySuspendTimer = null;
    }
  };

  const scheduleVisibilitySuspend = () => {
    if (retired) return;
    clearVisibilitySuspend();
    if (!isDocumentHidden()) {
      return;
    }
    visibilitySuspendTimer = setTimeout(() => {
      visibilitySuspendTimer = null;
      if (isDocumentHidden()) {
        suspendConnections("hidden_tab");
      }
    }, visibilitySuspendGraceMs);
  };

  const refreshHeartbeatLoop = (gameId) => {
    clearHeartbeat(gameId);
    const socket = sockets.get(gameId) ?? null;
    if (!socket || socket.readyState !== 1 || !shouldKeepConnectionsActive()) {
      return;
    }
    sendHeartbeat(gameId);
    heartbeatTimers.set(gameId, setInterval(() => sendHeartbeat(gameId), heartbeatMs));
  };

  const scheduleReconnect = (gameId) => {
    if (stoppedRecoveryGameIds.has(gameId)) {
      recordMetric("reconnect_skipped", { gameId, reason: "connection_failed" });
      return;
    }
    if (!desiredGameIds.has(gameId)) {
      recordMetric("reconnect_skipped", { gameId, reason: "game_not_desired" });
      return;
    }
    if (!shouldKeepConnectionsActive() || suspendedForInvisibility) {
      recordMetric("reconnect_skipped", { gameId, reason: "connections_suspended" });
      return;
    }
    clearReconnect(gameId);
    const reconnectAttempts = reconnectAttemptsByGameId.get(gameId) ?? 0;
    const jitter = 0.8 + Math.random() * 0.4;
    const delay = Math.round(Math.min(reconnectMaxMs, reconnectBaseMs * 2 ** reconnectAttempts * jitter));
    reconnectAttemptsByGameId.set(gameId, reconnectAttempts + 1);
    recordMetric("reconnect_scheduled", { gameId, reconnectAttempts: reconnectAttempts + 1, delayMs: delay });
    reconnectTimers.set(
      gameId,
      setTimeout(() => {
        if (!desiredGameIds.has(gameId)) {
          return;
        }
        connect(gameId);
      }, delay),
    );
  };

  const repair = (gameId, reason, evidence = {}) => {
    if (stoppedRecoveryGameIds.has(gameId)) return Promise.resolve();
    if (unsupportedProtocols.has(gameId) || !desiredGameIds.has(gameId)) return Promise.resolve();
    // Once HTTP restores authority, an unready replacement socket has no new
    // state to invalidate. Keep repairing it without interrupting board input.
    const background = httpRecoveredGames.has(gameId)
      && evidence.initialDone !== true && connectionState.get(gameId)?.initialDone !== true
      && ["socket_closed", "socket_error", "initial_snapshot_timeout", "websocket_unavailable", "http_poll"].includes(reason)
      && (advertisedEventSeqByGameId.get(gameId) ?? 0) <= Math.max(lastEventSeqByGameId.get(gameId) ?? 0, Number(getLastEventSeq(gameId) || 0));
    const previous = repairOwners.get(gameId);
    const superseded = Boolean(previous && previous.background && !background);
    if (previous && !superseded && reason !== "manual_reconnect") return previous.promise;
    const owner = { background };
    repairVersions.set(gameId, (repairVersions.get(gameId) ?? 0) + 1);
    if (!background || reason === "http_poll") clearPoll(gameId);
    repairOwners.set(gameId, owner);
    if (!background) httpRecoveredGames.delete(gameId);
    onRecovery({ gameId, reason, ...evidence, background, superseded });
    recordMetric("recovery_started", { gameId, reason });
    if (reason !== "http_poll") {
      clearReconnect(gameId);
      cleanupSocket(gameId, { closeReason: `recovery:${reason}` });
    }
    if (reason !== "http_poll" && shouldKeepConnectionsActive()) {
      if (["manual_reconnect", "pageshow", "visibility_resumed", "network_online"].includes(reason)) connect(gameId);
      else scheduleReconnect(gameId);
    }
    owner.promise = Promise.resolve().then(() => background && reason !== "http_poll" ? undefined : onReconcile({ gameId, reason })).then(() => {
      if (repairOwners.get(gameId) !== owner || !desiredGameIds.has(gameId)) return;
      httpRecoveredGames.add(gameId);
      recordMetric("recovery_reconciled", { gameId, reason });
      schedulePoll(gameId);
      // HTTP has restored authoritative state. A failed background socket must
      // not immediately reopen and re-block that evidence in this same pass.
      if (shouldKeepConnectionsActive() && !sockets.has(gameId) && !reconnectTimers.has(gameId)) scheduleReconnect(gameId);
    }).catch((error) => {
      if (repairOwners.get(gameId) !== owner) return;
      httpRecoveredGames.delete(gameId);
      if (background) onRecovery({ gameId, reason: "reconciliation_failed" });
      reportError(error);
      scheduleReconnect(gameId);
    }).finally(() => { if (repairOwners.get(gameId) === owner) repairOwners.delete(gameId); });
    return owner.promise;
  };

  const connect = (gameId) => {
    if (retired || unsupportedProtocols.has(gameId) || stoppedRecoveryGameIds.has(gameId)) return;
    if (!gameId) {
      return;
    }
    desiredGameIds.add(gameId);
    clearVisibilitySuspend();
    if (!shouldKeepConnectionsActive()) {
      scheduleVisibilitySuspend();
      return;
    }
    const existing = sockets.get(gameId) ?? null;
    if (existing && (existing.readyState === 0 || existing.readyState === 1)) {
      return;
    }

    if (typeof WebSocket === "undefined") {
      reportError(new Error("websocket_unavailable"));
      void repair(gameId,"websocket_unavailable");
      return;
    }

    cleanupSocket(gameId);
    clearReconnect(gameId);
    const reconnectAttempts = reconnectAttemptsByGameId.get(gameId) ?? 0;
    const lastEventSeq = Math.max(lastEventSeqByGameId.get(gameId) ?? 0, Number(getLastEventSeq(gameId) || 0));
    const sessionId = createSessionId();
    sessionIdByGameId.set(gameId, sessionId);
    lastEventSeqByGameId.set(gameId, lastEventSeq);
    onStatus({ state: "connecting", gameId, reconnectAttempts });

    let ws;
    try { ws = new WebSocket(createWsUrl({ identityId, gameId, sessionId, lastEventSeq, auth })); }
    catch {
      recordMetric("socket_constructor_failed", { gameId });
      reportError(new Error("websocket_constructor_failed"));
      void repair(gameId, "websocket_unavailable");
      return;
    }
    sockets.set(gameId, ws);
    const generation = (generations.get(gameId) ?? 0) + 1;
    generations.set(gameId, generation);
    const current = () => sockets.get(gameId) === ws && generations.get(gameId) === generation;
    const connection = { generation, initialDone: false, readinessDone: false, readinessPending: null, lastInboundAt: Date.now() };
    connection.initial = new Promise((resolve) => { connection.resolveInitial = resolve; });
    connectionState.set(gameId, connection);
    const reconnectGate = reconnectGates.get(gameId);
    if (reconnectGate) void connection.initial.then(result => { reconnectGate.resolve(result); if (reconnectGates.get(gameId) === reconnectGate) reconnectGates.delete(gameId); });
    connection.initialTimer = setTimeout(() => { if (current()) void repair(gameId, "initial_snapshot_timeout"); }, initialSnapshotTimeoutMs);
    connection.initialTimer.unref?.();
    const refreshWatchdog = () => {
      clearTimeout(connection.watchdog);
      connection.lastInboundAt = Date.now();
      connection.watchdog = setTimeout(() => { if (current() && shouldKeepConnectionsActive()) void repair(gameId, "inbound_timeout"); }, inboundTimeoutMs);
      connection.watchdog.unref?.();
    };
    const finishInitial = () => {
      if (!connection.initialDone) {
        connection.initialDone = true;
        clearPoll(gameId); degradedStartedAt.delete(gameId);
        httpRecoveredGames.delete(gameId);
        reconnectAttemptsByGameId.set(gameId, 0);
        clearTimeout(connection.initialTimer);
        connection.resolveInitial();
      }
      // Receiving state and completing journal recovery are distinct. A benign
      // admission/epoch race can defer readiness. The next valid current frame
      // rechecks it, under one owner, without reopening the healthy socket.
      if (connection.readinessDone || connection.readinessPending) return;
      const previousRepair = repairOwners.get(gameId);
      const previousRepairVersion = repairVersions.get(gameId) ?? 0;
      let repairRetired = false;
      const retirePreviousRepair = () => {
        const activeRepair = repairOwners.get(gameId);
        if (repairRetired || !current() || (repairVersions.get(gameId) ?? 0) !== previousRepairVersion
          || activeRepair !== undefined && activeRepair !== previousRepair) return false;
        repairRetired = true;
        repairOwners.delete(gameId);
        return true;
      };
      // Socket readiness transfers recovery ownership only after journal and
      // receipt reconciliation succeeds. Retire the captured fallback before
      // its obsolete HTTP read is cancelled, never a newer repair.
      const pending = Promise.resolve().then(() => current()
        ? onReady({ gameId, generation, isCurrent: current, retirePreviousRepair }) : false)
        .then(ready => {
          if (!current()) return;
          if (ready !== false) connection.readinessDone = repairRetired || retirePreviousRepair();
          recordMetric(connection.readinessDone ? "socket_readiness_accepted" : "socket_readiness_deferred", { gameId, socketGeneration: generation });
        })
        .catch(() => { if (current()) void repair(gameId, "reconciliation_failed"); })
        .finally(() => { if (connection.readinessPending === pending) connection.readinessPending = null; });
      connection.readinessPending = pending;
    };
    recordMetric("socket_opened", { gameId, reconnectAttempts });

    ws.addEventListener("open", () => {
      if (!current()) return;
      refreshWatchdog();
      onStatus({ state: "connected", gameId, reconnectAttempts: reconnectAttemptsByGameId.get(gameId) ?? 0 });
      refreshHeartbeatLoop(gameId);
    });

    ws.addEventListener("message", (event) => {
      if (!current()) return;
      try {
        const payload = JSON.parse(typeof event.data === "string" ? event.data : "{}");
        if (auth?.storageGeneration && payload.storageGeneration !== auth.storageGeneration) throw new Error("storage_reset");
        // Only a recognized frame from this current connection can establish
        // incompatibility. No snapshot is accepted here, including an old
        // server's missing auth marker. Storage authority remains fenced first.
        if (Number.isSafeInteger(payload.protocolVersion) && payload.protocolVersion > 0 && payload.protocolVersion !== SYNC_PROTOCOL_VERSION
          && payload.gameId === gameId && isSyncRevision(payload.eventSeq)
          && (payload.type === "heartbeat_ack" || (isAuthoritativeSyncEvent(payload) && validSyncSnapshot(payload.game, gameId)))) {
          const result = { upgradeRequired: true, protocolVersion: payload.protocolVersion };
          unsupportedProtocols.set(gameId, result);
          clearReconnect(gameId); clearPoll(gameId); repairOwners.delete(gameId);
          cleanupSocket(gameId, { closeReason: "upgrade_required", initialResult: result });
          onUnsupportedProtocol({ gameId, ...result, socketGeneration: generation });
          return;
        }
        if (auth?.enabled && payload.authProtocolVersion !== AUTH_PROTOCOL_VERSION) throw new Error("upgrade_required");
        if (payload.protocolVersion !== 2 || payload.gameId !== gameId || !isSyncRevision(payload.eventSeq)) throw new Error("invalid_socket_event");
        if (payload.type === "heartbeat_ack") {
          advertisedEventSeqByGameId.set(gameId, Math.max(advertisedEventSeqByGameId.get(gameId) ?? 0, payload.eventSeq));
          refreshWatchdog();
          const applied = Math.max(lastEventSeqByGameId.get(gameId) ?? 0, Number(getLastEventSeq(gameId) || 0));
          if (payload.eventSeq > applied) { void repair(gameId, "behind_server"); return; }
          finishInitial();
          return;
        }
        if (!isAuthoritativeSyncEvent(payload) || !validSyncSnapshot(payload.game, gameId)
          || (payload.commandOutcome && (!isSyncRevision(payload.commandOutcome.eventSeq) || payload.commandOutcome.eventSeq > payload.eventSeq || !isSyncRevision(payload.commandOutcome.gameplayRevision) || payload.commandOutcome.gameplayRevision > payload.game.gameplayRevision))) throw new Error("invalid_socket_snapshot");
        const applied = onEvent(payload, { gameId, generation, initial: !connection.initialDone });
        if (!current()) return;
        if (applied === false) throw new Error("snapshot_not_applied");
        lastEventSeqByGameId.set(gameId, Math.max(lastEventSeqByGameId.get(gameId) ?? 0, payload.eventSeq));
        refreshWatchdog();
        finishInitial();
      } catch {
        void repair(gameId, "invalid_socket_event");
      }
    });

    ws.addEventListener("error", () => {
      if (!current()) return;
      void repair(gameId, "socket_error");
      recordMetric("socket_error", { gameId });
      reportError(new Error("websocket_error"));
      onStatus({ state: "error", gameId, reconnectAttempts: reconnectAttemptsByGameId.get(gameId) ?? 0 });
    });

    ws.addEventListener("close", (event) => {
      if (!current()) {
        const staleCloseReason = closeReasonBySocket.get(ws);
        closeReasonBySocket.delete(ws);
        // Browsers report a failed connection as error followed by close. The
        // error already owns recovery and retires this socket, but the later
        // close is the only callback carrying the native close code. Preserve
        // that bounded evidence without reopening or transferring recovery.
        if (staleCloseReason === "recovery:socket_error") recordMetric("socket_closed", {
          gameId, reason: "socket_closed", closeCode: event.code, closeClean: event.wasClean, socketGeneration: generation,
        });
        return;
      }
      if (auth?.enabled && event.code === 4001 && !retired) { retired = true; disconnectAll(); onAuthLost(); return; }
      const closeReason = closeReasonBySocket.get(ws) ?? "unexpected_close";
      closeReasonBySocket.delete(ws);
      clearHeartbeat(gameId);
      clearTimeout(connection.initialTimer); clearTimeout(connection.watchdog); connection.resolveInitial(); connectionState.delete(gameId);
      const reconnectGate = {};
      reconnectGate.promise = new Promise((resolve) => { reconnectGate.resolve = resolve; });
      reconnectGates.set(gameId, reconnectGate);
      if (sockets.get(gameId) === ws) {
        sockets.delete(gameId);
      }
      if (closeReason.startsWith("intentional_suspend:")) {
        onStatus({ state: "suspended", gameId, reconnectAttempts: reconnectAttemptsByGameId.get(gameId) ?? 0 });
        recordMetric("socket_closed_by_client", { gameId, reason: closeReason });
        return;
      }
      if (closeReason === "intentional_disconnect" || closeReason === "pagehide") {
        onStatus({ state: "disconnected", gameId, reconnectAttempts: reconnectAttemptsByGameId.get(gameId) ?? 0 });
        recordMetric("socket_closed_by_client", { gameId, reason: closeReason });
        return;
      }
      onStatus({ state: "closed", gameId, reconnectAttempts: reconnectAttemptsByGameId.get(gameId) ?? 0 });
      if (desiredGameIds.has(gameId)) {
        // Receipt/snapshot recovery starts now, independently of socket backoff.
        void repair(gameId, "socket_closed", { initialDone: connection.initialDone, closeCode: event.code, closeClean: event.wasClean, socketGeneration: generation, advertisedEventSeq: advertisedEventSeqByGameId.get(gameId) ?? 0 });
      }
      recordMetric("socket_closed", { gameId, reason: "socket_closed",
        closeCode: event.code, closeClean: event.wasClean, socketGeneration: generation });
    });
  };

  const disconnectGame = (gameId) => {
    if (!gameId) {
      return;
    }
    desiredGameIds.delete(gameId);
    stoppedRecoveryGameIds.delete(gameId);
    clearPoll(gameId); degradedStartedAt.delete(gameId);
    httpRecoveredGames.delete(gameId);
    repairOwners.delete(gameId);
    reconnectGates.get(gameId)?.resolve(); reconnectGates.delete(gameId);
    clearReconnect(gameId);
    cleanupSocket(gameId, { closeReason: "intentional_disconnect", emitDisconnected: true });
  };

  const disconnectAll = () => {
    clearVisibilitySuspend();
    suspendedForInvisibility = false;
    const gameIds = new Set([...desiredGameIds, ...sockets.keys()]);
    desiredGameIds.clear();
    stoppedRecoveryGameIds.clear();
    for (const gameId of pollTimers.keys()) clearPoll(gameId);
    degradedStartedAt.clear();
    repairOwners.clear();
    httpRecoveredGames.clear();
    for (const gate of reconnectGates.values()) gate.resolve();
    reconnectGates.clear();
    for (const gameId of gameIds) {
      clearReconnect(gameId);
      cleanupSocket(gameId, { closeReason: "intentional_disconnect", emitDisconnected: true });
    }
  };

  const stopRecovery = (gameId) => {
    if (!gameId || stoppedRecoveryGameIds.has(gameId)) return false;
    stoppedRecoveryGameIds.add(gameId);
    clearPoll(gameId); degradedStartedAt.delete(gameId);
    clearReconnect(gameId); clearHeartbeat(gameId);
    httpRecoveredGames.delete(gameId); repairOwners.delete(gameId);
    reconnectGates.get(gameId)?.resolve(); reconnectGates.delete(gameId);
    cleanupSocket(gameId, { closeReason: "connection_failed", emitDisconnected: true });
    recordMetric("recovery_stopped", { gameId, reason: "connection_failed" });
    return true;
  };

  const retryRecovery = (gameId) => {
    if (!gameId) return Promise.resolve();
    stoppedRecoveryGameIds.delete(gameId);
    reconnectAttemptsByGameId.set(gameId, 0);
    return repair(gameId, "manual_reconnect");
  };

  const lifecycleListeners = [];
  const listen = (target, name, handler) => {
    const guarded = (...args) => { if (!retired) handler(...args); };
    target.addEventListener(name, guarded); lifecycleListeners.push(() => target.removeEventListener?.(name, guarded));
  };
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    listen(document, "visibilitychange", () => {
      if (isDocumentHidden()) {
        scheduleVisibilitySuspend();
        return;
      }
      clearVisibilitySuspend();
      for (const gameId of sockets.keys()) {
        refreshHeartbeatLoop(gameId);
      }
      resumeDesiredConnections("visibility_resumed");
    });
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    listen(window, "online", () => {
      for (const gameId of sockets.keys()) {
        refreshHeartbeatLoop(gameId);
      }
      resumeDesiredConnections("network_online");
    });

    listen(window, "offline", () => {
      recordMetric("network_hint", { online: false });
      // Keep a healthy socket and permit bounded probes even when this hint is wrong.
      for (const gameId of desiredGameIds) if (!sockets.has(gameId)) void repair(gameId, "network_hint");
    });

    listen(window, "pagehide", () => {
      for (const gameId of pollTimers.keys()) clearPoll(gameId);
      for (const gameId of [...sockets.keys()]) {
        cleanupSocket(gameId, { closeReason: "pagehide" });
      }
    });

    listen(window, "pageshow", () => {
      resumeDesiredConnections("pageshow");
    });
    listen(window, "beforeunload", () => {
      for (const gameId of [...sockets.keys()]) {
        sendPresenceHint(gameId, "disconnecting", { preferBeacon: true });
      }
    });
  }

  const waitForInitialSnapshot = (gameId) => {
    const pending = connectionState.get(gameId)?.initial ?? reconnectGates.get(gameId)?.promise;
    if (!pending) return Promise.resolve();
    let timer;
    return Promise.race([pending, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("initial_snapshot_wait_timeout")), initialSnapshotTimeoutMs);
    })]).finally(() => clearTimeout(timer));
  };
  return {
    connectGame: (gameId) => connect(gameId),
    waitForInitialSnapshot,
    prepareInitialLoad: async (gameId) => {
      if (unsupportedProtocols.has(gameId)) return unsupportedProtocols.get(gameId);
      if (!desiredGameIds.has(gameId)) return false;
      try { await waitForInitialSnapshot(gameId); }
      catch { await repair(gameId, "initial_load_fallback"); }
      return unsupportedProtocols.get(gameId) ?? true;
    },
    getAdvertisedEventSeq: (gameId) => advertisedEventSeqByGameId.get(gameId) ?? 0,
    disconnectGame,
    disconnectAll,
    disconnect: () => disconnectAll(),
    reconnectSafely: retryRecovery,
    stopRecovery,
    retire: () => { for (const remove of lifecycleListeners) remove(); retired = true; clearVisibilitySuspend(); disconnectAll(); },
    getDesiredGameIds: () => [...desiredGameIds],
  };
};

const createGameId = () => {
  const bytes = new Uint8Array(18);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
  return `game-${hex}`;
};

const getSeatForSide = (sideToMove) => (sideToMove === "P1" ? "Player 1" : "Player 2");
const getNextSeat = (seat) => (seat === "Player 1" ? "Player 2" : "Player 1");
const getSideForSeat = (seat) => (seat === "Player 1" ? "P1" : "P2");
const isPlayerRole = (role) => role === "Player 1" || role === "Player 2";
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

const createLocalRequestId = (prefix = "req") => {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Math.random().toString(16).slice(2)}-${Date.now().toString(16)}`;
};

const getSeatIdentity = (game, seat) => (seat === "Player 1" ? game.player1?.identityId ?? null : game.player2?.identityId ?? null);

const createParticipant = (identityId, at) => ({
  identityId,
  connected: true,
  joinedAt: at,
  lastHeartbeatAt: at,
  sessionCount: 1,
});

// Only presentation metadata is copied to optimistic seats. Branch control
// authority remains unavailable until the canonical creation response arrives.
const annotateComputerParticipants = (game, seats) => {
  for (const [side, seat] of [['p1','player1'],['p2','player2']]) {
    if (seats[side] && game[seat]) game[seat].computerProfile = seats[side];
  }
};

const buildLocalGameView = ({
  gameId,
  identityId,
  createdAt,
  state,
  selfPlayMode = false,
  selfPlayStartSide = "p1",
  player1 = null,
  player2 = null,
  viewers = [],
  myRole = "Player 1",
  notifications = ["Game creation pending sync"],
  initialSelectionAction = null,
}) => {
  const stableState = resolveToStability(clone(state), { artifactMode: "full" });
  const currentTurn = {
    index: stableState.turnIndex ?? 0,
    startedAt: createdAt,
    endedAt: null,
    playerSeat: getSeatForSide(stableState.sideToMove),
    status: "active",
    moveIndexes: [],
    lastMoveAt: null,
  };
  const legalActions = listLegalActions(stableState);
  const turnOwnerSeat = currentTurn.playerSeat;
  const controlSeat = turnOwnerSeat;
  const roleAllowsPlay =
    myRole === "Player 1" || myRole === "Player 2" || (selfPlayMode && player1?.identityId === identityId && player2?.identityId === identityId);

  return {
    id: gameId,
    createdAt,
    lastMoveAt: null,
    updatedAt: createdAt,
    selfPlayMode,
    ...(selfPlayMode ? {selfPlayStartSide} : {}),
    player1,
    player2,
    viewers,
    pendingJoinRequests: [],
    pendingRevertRequest: null,
    turns: [clone(currentTurn)],
    moves: [],
    notifications,
    myRole,
    inHistoryMode: false,
    historyIndex: null,
    currentSnapshot: clone(stableState),
    board: { state: clone(stableState) },
    currentTurn: clone(currentTurn),
    turnOwnerSeat,
    controlSeat,
    control: "turn-owner",
    legalActions,
    canRecordMove: roleAllowsPlay && legalActions.length > 0,
    canEndTurn: false,
    canJoinAsPlayer: false,
    canJoinAsViewer: false,
    showJoinActions: true,
    canInvite: true,
    inviteToken: gameId,
    initialSelectionAction: initialSelectionAction ? clone(initialSelectionAction) : null,
  };
};

const createCurrentTurnFromState = (game, stableState, createdAt, activeMoves, movesByTurn = null) => {
  const turnIndex = stableState.turnIndex ?? 0;
  const existingTurns = Array.isArray(game.turns) ? game.turns : [];
  const existingTurn = existingTurns.find((turn) => turn?.index === turnIndex) ?? null;
  const currentTurnMoves = movesByTurn
    ? (movesByTurn.get(turnIndex) ?? [])
    : activeMoves.filter((move) => move?.turnIndex === turnIndex);
  return {
    index: turnIndex,
    startedAt: existingTurn?.startedAt ?? currentTurnMoves[0]?.at ?? game.createdAt ?? createdAt,
    endedAt: null,
    playerSeat: existingTurn?.playerSeat ?? getSeatForSide(stableState.sideToMove),
    status: "active",
    moveIndexes: currentTurnMoves.map((move) => move.index),
    lastMoveAt: currentTurnMoves.at(-1)?.at ?? null,
  };
};

export const buildTurnsAfterRevert = (game, stableState, activeMoves, revertedAt) => {
  const movesByTurn = new Map();
  for (const move of activeMoves) {
    const turnMoves = movesByTurn.get(move.turnIndex) ?? [];
    turnMoves.push(move);
    movesByTurn.set(move.turnIndex, turnMoves);
  }
  const currentTurn = createCurrentTurnFromState(game, stableState, revertedAt, activeMoves, movesByTurn);
  const existingTurns = Array.isArray(game.turns) ? game.turns : [];
  const priorTurns = existingTurns
    .filter((turn) => turn && typeof turn.index === "number" && turn.index < currentTurn.index)
    .map((turn) => {
      const turnMoves = movesByTurn.get(turn.index) ?? [];
      return {
        ...clone(turn),
        moveIndexes: turnMoves.map((move) => move.index),
        lastMoveAt: turnMoves.at(-1)?.at ?? turn.lastMoveAt ?? null,
      };
    })
    .filter((turn) => turn.moveIndexes.length > 0);
  return [...priorTurns, currentTurn];
};

const buildOptimisticRevertRequestGame = ({ game, requestId, requesterIdentityId, targetMoveId }) => {
  const targetMoveIndex = Array.isArray(game.moves) ? game.moves.findIndex((move) => move?.moveId === targetMoveId) : -1;
  if (targetMoveIndex < 0) {
    throw createOperationError("The target move could not be found for the undo request.", "move_not_found");
  }
  const requestedAt = new Date().toISOString();
  const pendingRevertRequest = {
    requestId,
    requesterIdentityId,
    targetMoveId,
    targetMoveIndex,
    requestedAt,
    status: "pending",
  };
  const nextGame = clone(game);
  nextGame.pendingRevertRequest = pendingRevertRequest;
  nextGame.myPendingRevertRequest = pendingRevertRequest;
  nextGame.approvableRevertRequest = null;
  nextGame.notifications = ["Undo request pending approval", ...(Array.isArray(game.notifications) ? game.notifications : [])];
  nextGame.updatedAt = requestedAt;
  return nextGame;
};

const clearOptimisticRevertRequest = ({ game, notification }) => {
  const nextGame = clone(game);
  nextGame.pendingRevertRequest = null;
  nextGame.myPendingRevertRequest = null;
  nextGame.approvableRevertRequest = null;
  nextGame.notifications = [notification, ...(Array.isArray(game.notifications) ? game.notifications : [])];
  nextGame.updatedAt = new Date().toISOString();
  return nextGame;
};

const buildOptimisticApprovedRevertGame = ({
  game,
  requesterIdentityId,
  currentIdentityId,
  requestId,
  targetMoveId: explicitTargetMoveId = null,
}) => {
  const pendingRevertRequest = game.pendingRevertRequest ?? game.myPendingRevertRequest ?? game.approvableRevertRequest ?? null;
  const targetMoveId = explicitTargetMoveId ?? pendingRevertRequest?.targetMoveId ?? null;
  const targetMoveIndex = Array.isArray(game.moves)
    ? game.moves.findIndex((move) => move?.moveId === targetMoveId)
    : -1;
  const targetMove = targetMoveIndex >= 0 ? game.moves[targetMoveIndex] ?? null : null;
  if (targetMoveId && !targetMove?.selectionSnapshot && game.historyProjection === LIVE_HISTORY.snapshotValue) return game;
  if (!targetMoveId || !targetMove?.selectionSnapshot) {
    throw createOperationError("The undo target could not be resolved for local prediction.", "move_not_found");
  }
  const revertedAt = new Date().toISOString();
  const nextGame = clone(game);
  const moves = Array.isArray(nextGame.moves) ? nextGame.moves : [];
  for (let index = targetMoveIndex; index < moves.length; index += 1) {
    if (moves[index].undone === true) continue;
    moves[index].undone = true;
    moves[index].undoneAt = revertedAt;
    moves[index].undoneByIdentityId = requesterIdentityId;
    moves[index].pendingUndoRequestId = requestId;
  }
  const activeMoves = moves.filter((move) => move?.undone !== true);
  const stableState = resolveToStability(clone(targetMove.selectionSnapshot), { artifactMode: "full" });
  const currentTurn = createCurrentTurnFromState(game, stableState, revertedAt, activeMoves);
  const turns = buildTurnsAfterRevert(game, stableState, activeMoves, revertedAt);
  const turnOwnerSeat = currentTurn.playerSeat;
  const controlSeat = getControlSeatForTurn(stableState, turnOwnerSeat);
  const roleAllowsPlay = isPlayerRole(game.myRole);
  const latestActiveMove = activeMoves.at(-1) ?? null;
  const latestActiveMoveSeat = latestActiveMove ? getSeatForSide(latestActiveMove.actorSide) : null;
  const latestActiveMoveIdentity = latestActiveMoveSeat ? getSeatIdentity(game, latestActiveMoveSeat) : null;
  const legalActions = listLegalActions(stableState);

  return {
    ...nextGame,
    moves,
    pendingRevertRequest: null,
    myPendingRevertRequest: null,
    approvableRevertRequest: null,
    historyIndex: null,
    inHistoryMode: false,
    currentSnapshot: clone(stableState),
    board: {
      ...(nextGame.board ?? {}),
      state: clone(stableState),
    },
    currentTurn,
    turns,
    historySelectionAction: null,
    // Do not flash the undone ordinary target while acceptance is pending.
    // A forced sequence retains its legal continuation preview.
    initialSelectionAction: stableState.continuation && targetMove.action ? clone(targetMove.action) : null,
    turnOwnerSeat,
    controlSeat,
    control: controlSeat === turnOwnerSeat ? "turn-owner" : "opponent",
    legalActions,
    canRecordMove: roleAllowsPlay && legalActions.length > 0,
    canEndTurn:
      roleAllowsPlay && controlSeat === turnOwnerSeat && game.myRole === turnOwnerSeat && currentTurn.moveIndexes.length > 0,
    latestActiveMoveId: latestActiveMove?.moveId ?? null,
    canUndoLastMove: latestActiveMoveIdentity === currentIdentityId,
    pendingScenarioSelection: null,
    lastMoveAt: latestActiveMove?.at ?? null,
    updatedAt: revertedAt,
    notifications: ["Undo applied", ...(Array.isArray(game.notifications) ? game.notifications : [])],
  };
};

const readPendingLocalGames = (storage) => {
  const raw = storage?.getItem?.(PENDING_LOCAL_GAMES_KEY);
  if (!raw) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
};

const writePendingLocalGames = (storage, entries) => {
  if (!storage?.setItem) {
    return;
  }
  if (!entries || Object.keys(entries).length === 0) {
    storage.removeItem?.(PENDING_LOCAL_GAMES_KEY);
    return;
  }
  storage.setItem(PENDING_LOCAL_GAMES_KEY, JSON.stringify(entries));
};

const buildCommittedActionResult = ({ transport, gameId, fallback }) => {
  const game = transport.getAuthoritativeGame?.(gameId) ?? transport.getGameViewModel(gameId);
  return {
    ...(fallback ?? {}),
    ok: true,
    accepted: true,
    game,
    state: game?.board?.state ?? game?.currentSnapshot ?? fallback?.state ?? null,
    legalActions: Array.isArray(game?.legalActions) ? game.legalActions : fallback?.legalActions ?? [],
  };
};

const buildCommittedEndTurnResult = ({ transport, gameId, fallback }) => {
  const game = transport.getAuthoritativeGame?.(gameId) ?? transport.getGameViewModel(gameId);
  return {
    ...(fallback ?? {}),
    ok: true,
    accepted: true,
    game,
    state: game?.board?.state ?? game?.currentSnapshot ?? fallback?.state ?? null,
    legalActions: Array.isArray(game?.legalActions) ? game.legalActions : fallback?.legalActions ?? [],
    turn: game?.currentTurn ?? fallback?.turn ?? null,
    outcome: game?.board?.state?.outcome ?? game?.currentSnapshot?.outcome ?? fallback?.outcome ?? null,
  };
};

export const createSyncStore = ({
  storage,
  auth = null,
  onAuthLost = () => {},
  fetcher = fetch,
  random = Math.random,
  onEvent = () => {},
  onError = () => {},
  onStatus = () => {},
  onMetric = () => {},
  commandJournal,
  timing,
  diagnostics = null,
  createTransportStore = createLiveTransportStore,
  createSyncClient = createLiveSyncClient,
  createRecoveryClock = createRecoveryEpisodeClock,
} = {}) => {
  let active = true;
  const reportDiagnostic = event => { try { if (active) diagnostics?.record(event); } catch {} };
  // Capture this store's authenticated public identity, never a later global
  // account. It may seed only seats owned by the same transport identity.
  const account = auth?.enabled && auth.session?.authenticated ? auth.session.account : null;
  const capturedProfile = account && typeof account.id === 'string' && typeof account.username === 'string'
    ? {id:account.id,username:account.username,displayName:account.displayName || account.username} : null;
  const createKnownParticipant = (identityId, at) => ({
    ...createParticipant(identityId, at),
    ...(capturedProfile?.id === identityId ? {profile:{username:capturedProfile.username,displayName:capturedProfile.displayName}} : {}),
  });
  if (auth?.enabled || auth?.storageGeneration) {
    const base = storage, prefix = `${auth?.storageGeneration ? `righelt.storage.${auth.storageGeneration}.` : ""}${auth?.enabled ? `righelt.account.${auth.session.contextId || "anonymous"}.` : ""}`;
    const scopedKey=key=>!auth?.enabled && key===IDENTITY_KEY ? key : prefix+key;
    storage = { getItem: key => active ? base?.getItem(scopedKey(key)) : null,
      setItem: (key,value) => { if (active) base?.setItem(scopedKey(key),value); },
      removeItem: key => { if (active) base?.removeItem(scopedKey(key)); } };
  }
  const operationManager = createOperationManager();
  let pendingLocalGames = readPendingLocalGames(storage);
  let activeGameId = null;
  let recoveryPageHidden = false;
  let liveSync;
  const getRollbackFailureHandle = (gameId) => {
    if (!gameId) {
      return null;
    }
    const handle = operationManager.getHandle(getRollbackFailureId(gameId));
    return handle?.status === "failed" ? handle : null;
  };
  const dismissRollbackFailure = (gameId) => {
    const rollbackHandle = getRollbackFailureHandle(gameId);
    if (rollbackHandle) {
      operationManager.dismiss(rollbackHandle.id);
    }
  };
  const upsertRollbackFailure = (gameId, message) => {
    if (!gameId || typeof message !== "string" || message.trim().length === 0) {
      return null;
    }
    const game = transport.getGameViewModel(gameId);
    if (!game) {
      return null;
    }
    dismissRollbackFailure(gameId);
    return operationManager.createFailed({
      id: getRollbackFailureId(gameId),
      gameId,
      result: game,
      error: createOperationError(message, "authoritative_rollback"),
    });
  };
  const isPendingOptimisticGameCreation = (gameId) => {
    const createHandle = operationManager.getHandle(`create:${gameId}`);
    if (createHandle?.status === "pending") {
      return true;
    }
    const branchHandle = operationManager.getHandle(`branch:${gameId}`);
    const stored = readPendingLocalGames(storage)[gameId];
    return branchHandle?.status === "pending" || Boolean(stored && !isFailedLocalStub(stored));
  };
  const transport = createTransportStore({
    storage,
    auth,
    fetcher,
    random,
    commandJournal,
    timing,
    onDiagnostic: reportDiagnostic,
    beforeReconcile: (gameId, options) => options?.initialLoad && liveSync.prepareInitialLoad
      ? liveSync.prepareInitialLoad(gameId) : Promise.resolve(),
    shouldDeferCommandSend: (gameId, command) => {
      void command;
      return isPendingOptimisticGameCreation(gameId);
    },
  });
  const recoveryEpisodeClock = createRecoveryClock({
    onFailure: ({gameId, episodeId}) => {
      if (!active || activeGameId !== gameId) return;
      const current = transport.getRecoveryDiagnosticContext?.(gameId);
      if (current?.episodeId !== episodeId || current.activeEpisodeRelation !== 'active') return;
      liveSync?.stopRecovery?.(gameId);
      transport.stopConnectionRecovery?.(gameId, {episodeId});
    },
  });
  const syncRecoveryEpisodeClock = gameId => {
    if (!gameId) return recoveryEpisodeClock.snapshot();
    const game = transport.getGameViewModel(gameId);
    const context = transport.getRecoveryDiagnosticContext?.(gameId);
    if (!game?.recovering || !context?.episodeId) {
      recoveryEpisodeClock.resolve({gameId, episodeId: context?.episodeId});
      return recoveryEpisodeClock.snapshot();
    }
    return recoveryEpisodeClock.update({
      gameId,
      episodeId: context.episodeId,
      active: activeGameId === gameId,
      visible: !recoveryPageHidden && globalThis.document?.hidden !== true && globalThis.document?.visibilityState !== 'hidden',
      history: game.inHistoryMode === true,
    });
  };

  const getStoredPendingLocalGame = (gameId) => {
    pendingLocalGames = readPendingLocalGames(storage);
    return gameId ? pendingLocalGames[gameId] ?? null : null;
  };

  const savePendingLocalGame = (game) => {
    pendingLocalGames = {
      ...readPendingLocalGames(storage),
      [game.id]: clone(game),
    };
    writePendingLocalGames(storage, pendingLocalGames);
  };

  const clearPendingLocalGame = (gameId) => {
    if (!gameId) {
      return;
    }
    pendingLocalGames = readPendingLocalGames(storage);
    if (!pendingLocalGames[gameId]) {
      return;
    }
    delete pendingLocalGames[gameId];
    writePendingLocalGames(storage, pendingLocalGames);
  };

  const confirmOperation = (clientCommandId) => {
    const handle = operationManager.getHandle(clientCommandId);
    if (!handle) {
      return;
    }
    clearPendingLocalGame(handle.gameId);
    const finalResult =
      handle.result?.turn !== undefined
        ? buildCommittedEndTurnResult({ transport, gameId: handle.gameId, fallback: handle.result })
        : buildCommittedActionResult({ transport, gameId: handle.gameId, fallback: handle.result });
    operationManager.confirm(clientCommandId, finalResult);
  };

  const failOperation = (clientCommandId, error, { preserveLocalGame = false } = {}) => {
    if (!clientCommandId) {
      return;
    }
    const handle = operationManager.getHandle(clientCommandId);
    if (!preserveLocalGame) {
      clearPendingLocalGame(handle?.gameId ?? null);
    }
    operationManager.fail(clientCommandId, error);
  };

  const getUnifiedFailedOperations = (gameId) => {
    const game = transport.getGameViewModel(gameId);
    const localFailureMessage = getLocalFailureMessage(game);
    if (game && localFailureMessage) {
      return [createRollbackFailureHandle(game, localFailureMessage)];
    }
    const rollbackHandle = getRollbackFailureHandle(gameId);
    return rollbackHandle ? [rollbackHandle] : operationManager.getFailedOperations(gameId);
  };

  const markGameCreationFailed = (gameId) => {
    const game = transport.getGameViewModel(gameId);
    if (!game) {
      return;
    }
    markLocalStubFailed(gameId, {
      notification: "Game creation failed",
      message: GAME_CREATION_FAILED_BANNER,
    });
  };

  const markLocalStubFailed = (gameId, { notification, message }) => {
    const game = transport.getGameViewModel(gameId);
    if (!game) {
      return null;
    }
    const failedGame = {
      ...clone(game),
      syncStatus: "ready",
      notifications: [
        notification,
        ...(Array.isArray(game.notifications) ? game.notifications.filter((entry) => entry !== notification) : []),
      ],
      pendingMoves: [],
      pendingCommandCount: 0,
      localFailureMessage:
        typeof message === "string" && message.trim().length > 0 ? message.trim() : "The operation could not be completed.",
    };
    transport.applyLiveGameUpdate({ game: failedGame });
    savePendingLocalGame(failedGame);
    syncActiveGame();
    return failedGame;
  };

  const failDependentOperationsForGame = (gameId, error, excludedOperationIds = [], options = {}) => {
    const excluded = new Set(excludedOperationIds.filter(Boolean));
    const pendingOperations = operationManager.getPendingOperations(gameId);
    for (const handle of pendingOperations) {
      if (excluded.has(handle.id)) {
        continue;
      }
      failOperation(handle.id, error, options);
    }
  };

  const optimisticOperationOwner = new Map();
  const runOptimisticGameOperation = ({ id, gameId, buildOptimisticGame, commit }) => {
    const currentGame = transport.getGameViewModel(gameId);
    if (!currentGame) {
      throw createOperationError(`Game ${gameId} is not loaded.`, "game_not_loaded");
    }
    if (currentGame.sharedMutationsBlocked) throw createOperationError("Recovery is in progress.", "sync_recovering");
    const previousGame = clone(currentGame);
    const operationSequence = transport.getLastEventSeq(gameId);
    optimisticOperationOwner.set(gameId, id);
    const optimisticGame = buildOptimisticGame(previousGame);
    if(transport.applyGamePreview)transport.applyGamePreview(gameId,optimisticGame);
    else transport.applyLiveGameUpdate({ game: optimisticGame });

    const handle = operationManager.enqueue({
      id,
      gameId,
      result: optimisticGame,
    });

    void Promise.resolve()
      .then(() => commit())
      .then((game) => {
        // The transport already applied the response with its authoritative sequence.
        operationManager.confirm(id, transport.getGameViewModel(gameId) ?? game ?? optimisticGame);
      })
      .catch((error) => {
        if (error.code !== "delivery_unknown" && optimisticOperationOwner.get(gameId) === id && transport.getLastEventSeq(gameId) === operationSequence) {if(transport.applyGamePreview)transport.applyGamePreview(gameId,null);else transport.applyLiveGameUpdate({ game: previousGame });}
        operationManager.fail(id, error);
      });

    return handle;
  };

  transport.subscribe((change) => {
    const clientCommandId = typeof change?.clientCommandId === "string" ? change.clientCommandId : null;
    const gameId = typeof change?.gameId === "string" ? change.gameId : null;
    const failureNotice = typeof change?.failureNotice === "string" ? change.failureNotice.trim() : "";
    if (change?.type === "journal_restored") for (const id of change.clientCommandIds) operationManager.enqueue({ id, gameId, result: transport.getGameViewModel(gameId) });
    if (change?.type === "authoritative_update" && clientCommandId) {
      confirmOperation(clientCommandId);
    }
    if (change?.type === "optimistic_enqueue" && gameId) {
      dismissRollbackFailure(gameId);
    }
    if (change?.type === "shared_request_rejected" && clientCommandId) {
      // The caller owns operation-specific feedback. A lease/control rejection
      // is not evidence that a human move was lost or rolled back.
      failOperation(clientCommandId, createOperationError("This request could not be completed.", change.reason ?? "shared_request_rejected"));
    }
    if (change?.type === "optimistic_rollback" && clientCommandId) {
      failOperation(
        clientCommandId,
        createOperationError(failureNotice || "Board changed before your move was recorded. Check it and try again.", "optimistic_rollback"),
      );
      if (isObsoleteComputerRejection(change.computer,change.reason)) {
        // Keep the rejected handle's promise settled for its computer session,
        // but do not present obsolete computer intent as a failed human move.
        operationManager.dismiss(clientCommandId);
      } else {
        const rejectedMoves = operationManager.getFailedOperations(gameId).filter((handle) => handle.error?.code === "optimistic_rollback").length;
        const notice = failureNotice || "Board changed before your move was recorded. Check it and try again.";
        upsertRollbackFailure(gameId, rejectedMoves > 1 ? notice.replace("your move could", "your moves could") : notice);
      }
    }
    if (change?.type === "optimistic_desynced" && clientCommandId) {
      failOperation(
        clientCommandId,
        createOperationError("We couldn’t record your move. Please reconnect.", "optimistic_desynced"),
      );
      upsertRollbackFailure(gameId, failureNotice || "We couldn’t record your move. Please reconnect.");
    }
    if (gameId && ["connection_recovery_changed", "connection_failed", "connection_retry_started", "optimistic_confirming", "confirmation_budget_expired", "journal_restored", "history_mode_changed", "authoritative_update"].includes(change?.type)) {
      syncRecoveryEpisodeClock(gameId);
    }

  });

  liveSync = createSyncClient({
    presenceFetcher: fetcher,
    auth,
    onAuthLost,
    identityId: transport.getIdentityId(),
    initialSnapshotTimeoutMs: timing?.requestTimeoutMs,
    inboundTimeoutMs: timing?.inboundTimeoutMs,
    heartbeatMs: timing?.heartbeatIntervalMs,
    onRecovery: ({ gameId, reason, background, superseded, closeCode, closeClean, socketGeneration, advertisedEventSeq }) => {
      if (superseded) transport.prepareSafeReconnect?.(gameId);
      if (!background) transport.setConnectionRecovering?.(gameId, true, {
        requireSocketAuthority: true, reason, closeCode, closeClean, socketGeneration, advertisedEventSeq,
      });
      if (!background) syncRecoveryEpisodeClock(gameId);
    },
    onReconcile: ({ gameId }) => transport.reconcileGame?.(gameId),
    onReady: async ({ gameId, isCurrent = () => true, retirePreviousRepair = () => {} }) => {
      if (transport.finishSocketRecovery) return transport.finishSocketRecovery(gameId, { isCurrent, beforeRetire: retirePreviousRepair });
      if (transport.getGameViewModel(gameId)?.pendingCommandCount > 0) await transport.reconcileGame?.(gameId);
      if (!isCurrent()) return false;
      transport.setConnectionRecovering?.(gameId, false);
    },
    getLastEventSeq: (gameId) => (gameId ? transport.getLastEventSeq(gameId) : 0),
    onUnsupportedProtocol: ({ gameId }) => { if (active) transport.markUpgradeRequired?.(gameId); },
    onEvent: (payload, context = {}) => {
      if (!active) return false;
      if (isAuthoritativeSyncEvent(payload)) {
        const applied = transport.applyLiveGameUpdate({
          game: payload.game,
          eventSeq: payload.eventSeq,
          clientCommandId: payload.clientCommandId ?? null,
          commandOutcome: payload.commandOutcome ?? null,
          ...(payload.type === "state_sync" ? { baseline: true } : {}),
          ...(payload.actionContractVersion !== undefined ? { actionContractVersion: payload.actionContractVersion } : {}),
        });
        if (applied === null) return false;
      }
      onEvent(payload, context);
      return true;
    },
    onError,
    onStatus,
    onMetric: metric => {
      const types = { recovery_started: 'recovery_started', recovery_reconciled: 'health',
        socket_opened: 'socket', socket_error: 'socket', socket_closed: 'socket', socket_constructor_failed: 'socket',
        socket_readiness_deferred: 'readiness', socket_readiness_accepted: 'readiness',
        network_hint: 'lifecycle', connections_suspended: 'lifecycle' };
      const recoveryContext = metric.gameId ? transport.getRecoveryDiagnosticContext?.(metric.gameId) : null;
      if (types[metric.type]) reportDiagnostic({ type: types[metric.type], gameId: metric.gameId,
        ...(metric.type === 'socket_readiness_accepted' ? { gate: 'ready' } : metric.type === 'socket_readiness_deferred' ? { gate: 'unknown' } : {}),
        reason: metric.reason ?? (metric.type === 'network_hint' ? 'network_hint' : metric.type === 'socket_constructor_failed' ? 'websocket_constructor_failed' : undefined),
        retry: metric.reconnectAttempts, socketGeneration: metric.socketGeneration,
        closeCode: metric.closeCode, closeClean: metric.closeClean,
        episodeId: recoveryContext?.episodeId, activeEpisodeRelation: recoveryContext?.activeEpisodeRelation ?? 'none',
        online: metric.online });
      onMetric(metric);
    },
  });

  const syncActiveGame = () => {
    if (!active) return;
    if (auth?.enabled && auth.pendingLogout) {
      liveSync.disconnectAll();
      return;
    }
    // navigator.onLine is only a hint. Keep the active route desired so current
    // sockets and bounded HTTP recovery can prove connectivity themselves.
    if (!activeGameId) {
      liveSync.disconnectAll();
      return;
    }
    const activeGame =
      activeGameId && typeof transport.getGameViewModel === "function" ? transport.getGameViewModel(activeGameId) : null;
    const desiredGameIds = isFailedLocalStub(activeGame) || isPendingOptimisticGameCreation(activeGameId) ? new Set() : new Set([activeGameId]);
    for (const gameId of liveSync.getDesiredGameIds()) {
      if (!desiredGameIds.has(gameId)) {
        liveSync.disconnectGame(gameId);
      }
    }
    for (const gameId of desiredGameIds) {
      if (!liveSync.getDesiredGameIds().includes(gameId)) {
        liveSync.connectGame(gameId);
      }
    }
  };

  const storeListeners = [];
  const listenToStore = (name, handler) => { const guarded = event => { if (active) handler(event); }; window.addEventListener(name, guarded); storeListeners.push(() => window.removeEventListener?.(name, guarded)); };
  const manualRecoveries = new Map();
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    const onRecoveryVisibility = () => syncRecoveryEpisodeClock(recoveryEpisodeClock.snapshot().gameId);
    document.addEventListener('visibilitychange', onRecoveryVisibility);
    storeListeners.push(() => document.removeEventListener?.('visibilitychange', onRecoveryVisibility));
  }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    listenToStore("storage", (event) => {
      if (!active) return;
      if (event.key !== PENDING_LOCAL_GAMES_KEY || !activeGameId) return;
      const gameId = activeGameId;
      try {
        const before = JSON.parse(event.oldValue || "{}")[gameId];
        const after = JSON.parse(event.newValue || "{}")[gameId];
        if (JSON.stringify(before) === JSON.stringify(after)) return;
      } catch { return; }
      const stored = getStoredPendingLocalGame(gameId);
      if (stored) {
        transport.applyLiveGameUpdate({ game: stored });
        if (isFailedLocalStub(stored)) {
          transport.discardPendingCommands?.(gameId, { notice: stored.localFailureMessage });
          failDependentOperationsForGame(gameId, createOperationError(stored.localFailureMessage), [], { preserveLocalGame: true });
        }
        syncActiveGame();
      } else {
        void transport.loadGame(gameId).then(() => {
          if (activeGameId !== gameId) return;
          syncActiveGame();
          transport.flushPendingCommands?.(gameId);
        }).catch(onError);
      }
    });
    listenToStore("online", () => {
      syncActiveGame();
    });
    listenToStore("pagehide", () => {
      recoveryPageHidden = true;
      syncRecoveryEpisodeClock(recoveryEpisodeClock.snapshot().gameId);
      try { void diagnostics?.flush({ keepalive: true }); } catch {}
    });
    listenToStore("pageshow", () => {
      recoveryPageHidden = false;
      syncRecoveryEpisodeClock(recoveryEpisodeClock.snapshot().gameId);
    });
  }

  return {
    ...transport,
    reconnectSafely: gameId => {
      if (manualRecoveries.has(gameId)) return manualRecoveries.get(gameId);
      const terminalRetry = transport.retryConnectionRecovery?.(gameId) === true;
      if (terminalRetry) recoveryEpisodeClock.resolve({gameId, episodeId: recoveryEpisodeClock.snapshot().episodeId});
      transport.prepareSafeReconnect?.(gameId);
      const attempt = Promise.resolve(liveSync.reconnectSafely?.(gameId) ?? transport.reconcileGame(gameId)).finally(() => { if (manualRecoveries.get(gameId) === attempt) manualRecoveries.delete(gameId); });
      manualRecoveries.set(gameId, attempt); return attempt;
    },
    retire() { active = false; recoveryEpisodeClock.dispose(); try { diagnostics?.retire(); } catch {} storeListeners.splice(0).forEach(remove => remove()); activeGameId = null; liveSync.retire?.(); liveSync.disconnectAll(); transport.retire?.(); },
    loadGame: async (gameId, options = {}) => {
      const localPendingGame = transport.getGameViewModel(gameId) ?? getStoredPendingLocalGame(gameId);
      const hasPendingOperation = operationManager.getPendingOperations(gameId).length > 0;
      const shouldHydrateLocalGame = Boolean(localPendingGame) && (hasPendingOperation || isFailedLocalStub(localPendingGame));
      if (shouldHydrateLocalGame) {
        if (!transport.getGameViewModel(gameId)) {
          transport.applyLiveGameUpdate({ game: localPendingGame });
        }
        return transport.getGameViewModel(gameId) ?? localPendingGame;
      }
      try {
        const loadedGame = await transport.loadGame(gameId, options);
        clearPendingLocalGame(gameId);
        return loadedGame;
      } catch (error) {
        const fallbackPendingGame = getStoredPendingLocalGame(gameId);
        const fallbackGame = transport.getGameViewModel(gameId) ?? fallbackPendingGame;
        if (fallbackGame && (fallbackPendingGame || hasPendingOperation || isFailedLocalStub(fallbackGame))) {
          if (fallbackPendingGame) {
            transport.applyLiveGameUpdate({ game: fallbackPendingGame });
          }
          return transport.getGameViewModel(gameId) ?? fallbackPendingGame ?? fallbackGame;
        }
        throw error;
      }
    },
    createGame: ({ selfPlayMode = false, creatorSide = "p1", computer, computerModelId = CURRENT_COMPUTER_MODEL.id } = {}) => {
      computer = computer ? {...computer} : computer;
      const gameId = createGameId();
      const createdAt = new Date().toISOString();
      const identityId = transport.getIdentityId();
      const player1 = selfPlayMode || creatorSide === "p1" ? createKnownParticipant(identityId, createdAt) : null;
      const player2 = selfPlayMode || creatorSide === "p2" ? createKnownParticipant(identityId, createdAt) : null;
      const stubGame = buildLocalGameView({
        gameId,
        identityId,
        createdAt,
        state: createInitialState(),
        selfPlayMode,
        selfPlayStartSide: creatorSide,
        player1,
        player2,
        myRole: creatorSide === "p2" && !selfPlayMode ? "Player 2" : "Player 1",
        notifications: ["Game creation pending sync"],
      });
      if (computer) { stubGame.computer = createComputerControl(identityId, computer, computerModelId); annotateComputerParticipants(stubGame,stubGame.computer.seats); stubGame.awaitingCreation = true; stubGame.canRecordMove = false; stubGame.canEndTurn = false; }
      transport.applyLiveGameUpdate({ game: stubGame });
      savePendingLocalGame(stubGame);

      const handle = operationManager.enqueue({
        id: `create:${gameId}`,
        gameId,
        result: stubGame,
      });

      void transport
        .createGame({ selfPlayMode, gameId, creatorSide, computer, computerModelId })
        .then((game) => {
          if (game?.id !== gameId) {
            const mismatchError = createGameIdMismatchError("Game creation", gameId, game?.id ?? "unknown");
            transport.discardPendingCommands?.(gameId, {
              notice: GAME_CREATION_FAILED_BANNER,
            });
            markGameCreationFailed(gameId);
            failOperation(`create:${gameId}`, mismatchError, { preserveLocalGame: true });
            failDependentOperationsForGame(gameId, mismatchError, [`create:${gameId}`], { preserveLocalGame: true });
            return;
          }
          transport.applyLiveGameUpdate({ game });
          operationManager.confirm(`create:${gameId}`, transport.getGameViewModel(gameId) ?? game);
          clearPendingLocalGame(gameId);
          syncActiveGame();
          transport.flushPendingCommands?.(gameId);
        })
        .catch((error) => {
          transport.discardPendingCommands?.(gameId, {
            notice: GAME_CREATION_FAILED_BANNER,
          });
          markGameCreationFailed(gameId);
          failOperation(`create:${gameId}`, error, { preserveLocalGame: true });
          failDependentOperationsForGame(gameId, error, [`create:${gameId}`], { preserveLocalGame: true });
        });

      return handle;
    },
    applyGameAction: async ({ gameId, state, action, computer, admissionGuard }) => {
      const response = await transport.applyGameAction({ gameId, state, action, computer, admissionGuard });
      if (!response?.accepted || typeof response?.clientCommandId !== "string") {
        return response;
      }
      const handle = operationManager.enqueue({ id: response.clientCommandId, gameId, result: response });
      const outcome = transport.getCommandOutcome?.(gameId, response.clientCommandId);
      if (outcome?.outcome === "accepted") operationManager.confirm(handle.id);
      if (outcome?.outcome === "rejected") {
        operationManager.fail(handle.id, createOperationError(outcome.reason));
        if(isObsoleteComputerRejection(computer,outcome.reason))operationManager.dismiss(handle.id);
      }
      return handle;
    },
    endTurn: async ({ gameId }) => {
      const response = await transport.endTurn({ gameId });
      if (typeof response?.clientCommandId !== "string") {
        return response;
      }
      const handle = operationManager.enqueue({ id: response.clientCommandId, gameId, result: response });
      const outcome = transport.getCommandOutcome?.(gameId, response.clientCommandId);
      if (outcome?.outcome === "accepted") operationManager.confirm(handle.id);
      if (outcome?.outcome === "rejected") operationManager.fail(handle.id, createOperationError(outcome.reason));
      return handle;
    },
    selectHistoryMove: ({ gameId, moveIndex, moveId = null }) => {
      const id=`history:${gameId}:${moveIndex}:${Date.now()}`;
      const read=transport.selectHistoryMove({gameId,moveIndex,moveId});
      return createReadSettlementHandle({id,gameId,read,pendingResult:transport.getGameViewModel(gameId)});
    },
    captureHistoryView: options => transport.captureHistoryView(options),
    restoreHistoryView: options => transport.restoreHistoryView(options),
    returnToLive: ({ gameId }) => operationManager.createCommitted({
      id: `live:${gameId}:${Date.now()}`, gameId,
      result: transport.returnToLive({ gameId }),
    }),
    launchHistoryBranch: ({
      sourceGameId,
      sourceMoveIndex,
      sourceDecisionId = null, sourceGameplayRevision = null, creatorSide = "p1", computer, computerModelId = CURRENT_COMPUTER_MODEL.id,
      scenario,
      initialSelectionAction,
      participantCopyMode,
      selfPlayMode = false,
    } = {}) => {
      computer = computer ? {...computer} : computer;
      const gameId = createGameId();
      const createdAt = new Date().toISOString();
      const identityId = transport.getIdentityId();
      const sourceGame = transport.getGameViewModel(sourceGameId);
      if (sourceGame?.sharedMutationsBlocked) throw createOperationError("Recovery is in progress.", "sync_recovering");
      const sideToMoveSeat = getSeatForSide(scenario?.resultingState?.sideToMove ?? "P1");
      let player1 = null;
      let player2 = null;
      let viewers = [];
      let myRole = sideToMoveSeat;

      myRole = creatorSide === 'p2' ? 'Player 2' : 'Player 1';
      if (creatorSide === 'p2') player2 = createKnownParticipant(identityId, createdAt);
      else player1 = createKnownParticipant(identityId, createdAt);
      if (selfPlayMode || computer) { player1 = createKnownParticipant(identityId, createdAt); player2 = clone(player1); }

      const stubGame = buildLocalGameView({
        gameId,
        identityId,
        createdAt,
        state: scenario?.resultingState ?? createInitialState(),
        selfPlayMode,
        player1,
        player2,
        viewers,
        myRole,
        notifications: ["History branch pending sync"],
        initialSelectionAction,
      });
      if (computer) annotateComputerParticipants(stubGame,createComputerControl(identityId,computer,computerModelId).seats);
      // The server derives the branch position. Do not queue moves against a client preview.
      stubGame.awaitingCreation = true; stubGame.canRecordMove = false; stubGame.canEndTurn = false;
      transport.applyLiveGameUpdate({ game: stubGame });
      savePendingLocalGame(stubGame);

      const handle = operationManager.enqueue({
        id: `branch:${gameId}`,
        gameId,
        result: { game: stubGame },
      });

      void transport
        .launchHistoryBranch({
          gameId,
          sourceGameId,
          sourceMoveIndex,
          sourceDecisionId, sourceGameplayRevision, creatorSide, computer, computerModelId,
          scenario,
          initialSelectionAction,
          participantCopyMode,
          selfPlayMode,
        })
        .then((result) => {
          if (result?.game?.id !== gameId) {
            const mismatchError = createGameIdMismatchError("History branch creation", gameId, result?.game?.id ?? "unknown");
            transport.discardPendingCommands?.(gameId, {
              notice: "Queued local actions were cleared because history branch creation failed to bind to the expected game id.",
            });
            markLocalStubFailed(gameId, {
              notification: "History branch creation failed",
              message: mismatchError.message,
            });
            failOperation(`branch:${gameId}`, mismatchError, { preserveLocalGame: true });
            failDependentOperationsForGame(gameId, mismatchError, [`branch:${gameId}`], { preserveLocalGame: true });
            return;
          }
          if (result?.game) {
            transport.applyLiveGameUpdate({ game: result.game });
          }
          operationManager.confirm(`branch:${gameId}`, {
            ...(result ?? {}),
            game: transport.getGameViewModel(gameId) ?? result?.game ?? stubGame,
          });
          clearPendingLocalGame(gameId);
          syncActiveGame();
          transport.flushPendingCommands?.(gameId);
        })
        .catch((error) => {
          transport.discardPendingCommands?.(gameId, {
            notice: "Queued local actions were cleared because history branch creation failed.",
          });
          markLocalStubFailed(gameId, {
            notification: "History branch creation failed",
            message: error?.message || "History branch creation failed.",
          });
          failOperation(`branch:${gameId}`, error, { preserveLocalGame: true });
          failDependentOperationsForGame(gameId, error, [`branch:${gameId}`], { preserveLocalGame: true });
        });

      return handle;
    },
    requestRevertToMove: ({ gameId, targetMoveId }) => {
      const currentGame = transport.getGameViewModel(gameId);
      if (!currentGame) {
        throw createOperationError(`Game ${gameId} is not loaded.`, "game_not_loaded");
      }
      const requesterIdentityId = transport.getIdentityId();
      const targetMove = Array.isArray(currentGame.moves) ? currentGame.moves.find((move) => move?.moveId === targetMoveId) ?? null : null;
      // An evicted decision is resolved from the immutable server archive. Do not
      // fabricate an optimistic board from a different retained move.
      const requesterSeat = isPlayerRole(currentGame.myRole) ? currentGame.myRole : getSeatForSide(targetMove?.actorSide ?? currentGame.board.state.sideToMove);
      const approverIdentityId = getSeatIdentity(currentGame, getNextSeat(requesterSeat));
      const requestId = createLocalRequestId("revert");
      return runOptimisticGameOperation({
        id: `revert-request:${requestId}`,
        gameId,
        buildOptimisticGame: (game) =>
          !targetMove ? game : requiresUndoApproval(requesterIdentityId, approverIdentityId)
            ? buildOptimisticRevertRequestGame({ game, requestId, requesterIdentityId, targetMoveId })
            : buildOptimisticApprovedRevertGame({
                game,
                requesterIdentityId,
                currentIdentityId: requesterIdentityId,
                requestId,
                targetMoveId,
              }),
        commit: async () => transport.requestRevertToMove({ gameId, targetMoveId, requestId }),
      });
    },
    approveRevertRequest: ({ gameId, requestId }) => {
      const currentGame = transport.getGameViewModel(gameId);
      const requesterIdentityId = currentGame?.pendingRevertRequest?.requesterIdentityId ?? currentGame?.myPendingRevertRequest?.requesterIdentityId;
      const currentIdentityId = transport.getIdentityId();
      if (!requesterIdentityId) {
        throw createOperationError("No pending undo request is available to approve.", "request_not_found");
      }
      return runOptimisticGameOperation({
        id: `revert-approve:${requestId}`,
        gameId,
        buildOptimisticGame: (game) => buildOptimisticApprovedRevertGame({ game, requesterIdentityId, currentIdentityId, requestId }),
        commit: async () => transport.approveRevertRequest({ gameId, requestId }),
      });
    },
    rejectRevertRequest: ({ gameId, requestId }) =>
      runOptimisticGameOperation({
        id: `revert-reject:${requestId}`,
        gameId,
        buildOptimisticGame: (game) => clearOptimisticRevertRequest({ game, notification: "Undo request rejected" }),
        commit: async () => transport.rejectRevertRequest({ gameId, requestId }),
      }),
    rescindRevertRequest: ({ gameId, requestId }) =>
      runOptimisticGameOperation({
        id: `revert-rescind:${requestId}`,
        gameId,
        buildOptimisticGame: (game) => clearOptimisticRevertRequest({ game, notification: "Undo request rescinded" }),
        commit: async () => transport.rescindRevertRequest({ gameId, requestId }),
      }),
    setActiveGameId: (gameId) => {
      const previousActiveGameId = activeGameId;
      const previousRecoveryGameId = recoveryEpisodeClock.snapshot().gameId;
      activeGameId = gameId || null;
      transport.setRulesActiveGame?.(activeGameId);
      syncActiveGame();
      if (previousActiveGameId && previousActiveGameId !== activeGameId) {
        // Let a terminal destination retire synchronously with its exact reason.
        // This deferred fallback owns only a still-live cold read after route exit.
        queueMicrotask(() => {
          if (active && activeGameId !== previousActiveGameId) {
            transport.retireColdDestinationRecovery?.(previousActiveGameId, { reason: "unavailable" });
          }
        });
      }
      if (auth?.enabled && auth.pendingLogout) {
        recoveryEpisodeClock.reset();
        return;
      }
      if (previousRecoveryGameId && previousRecoveryGameId !== activeGameId) syncRecoveryEpisodeClock(previousRecoveryGameId);
      if (activeGameId) syncRecoveryEpisodeClock(activeGameId);
    },
    getActiveGameId: () => activeGameId,
    getGameHandle: (gameId) => {
      if (!gameId) {
        return null;
      }
      const pendingHandle =
        operationManager.getHandle(`create:${gameId}`) ??
        operationManager.getHandle(`branch:${gameId}`) ??
        null;
      if (pendingHandle) {
        return pendingHandle;
      }
      const game = transport.getGameViewModel(gameId);
      return game ? operationManager.createCommitted({ id: `game:${gameId}`, gameId, result: game }) : null;
    },
    getPendingOperations: (gameId) => operationManager.getPendingOperations(gameId),
    getFailedOperations: (gameId) => getUnifiedFailedOperations(gameId),
    dismissFailedOperation: (operationId) => {
      const handle = operationManager.getHandle(operationId);
      if (handle?.status === "failed") {
        if (handle.gameId) {
          const rollbackFailureId = getRollbackFailureId(handle.gameId);
          for (const failedHandle of operationManager.getFailedOperations(handle.gameId)) {
            if (failedHandle.id !== handle.id && (failedHandle.id === rollbackFailureId || operationId === rollbackFailureId)) {
              operationManager.dismiss(failedHandle.id);
            }
          }
        }
        operationManager.dismiss(operationId);
        return;
      }
      const rollbackGameId = getRollbackFailureGameId(operationId);
      if (rollbackGameId) {
        const game = transport.getGameViewModel(rollbackGameId);
        if (isFailedLocalStub(game)) {
          const nextGame = clone(game);
          delete nextGame.localFailureMessage;
          transport.applyLiveGameUpdate({ game: nextGame });
          clearPendingLocalGame(rollbackGameId);
        }
        for (const failedHandle of operationManager.getFailedOperations(rollbackGameId)) {
          operationManager.dismiss(failedHandle.id);
        }
      }
    },
    dismissOperation: (operationId) => operationManager.dismiss(operationId),
  };
};
