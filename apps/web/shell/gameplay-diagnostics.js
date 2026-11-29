const LIMIT = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BLOCK_REASONS = new Set([
  'sync_recovering', 'account_service_unavailable', 'maintenance', 'session_changed',
  'storage_blocked', 'rules_checking', 'invalid_response', 'invalid_credentials',
  'upgrade_required', 'connection_failed', 'request_timeout', 'unavailable',
]);
const scalar = value => value === null || typeof value === 'boolean' || typeof value === 'number'
  || typeof value === 'string' && value.length <= 256 ? value : undefined;
const integer = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const id = value => typeof value === 'string' && (UUID.test(value) || /^v2:[A-Za-z0-9._:-]{1,192}$/.test(value)) ? value : undefined;
const actionSummary = action => action && typeof action === 'object' ? Object.freeze(Object.fromEntries(Object.entries({
  type: scalar(action.type), actorId: scalar(action.actorId), targetId: scalar(action.targetId),
  from: action.from && { row: integer(action.from.row), col: integer(action.from.col) },
  to: action.to && { row: integer(action.to.row), col: integer(action.to.col) },
}).filter(([, value]) => value !== undefined))) : undefined;
const normalizedReason = value => BLOCK_REASONS.has(value) ? value : value === 'temporarily_unavailable'
  ? 'account_service_unavailable' : value === 'journal_timeout' || value === 'storage_unavailable'
    ? 'storage_blocked' : value === 'rules_cancelled' ? 'rules_checking' : value ? 'unavailable' : undefined;
const policySnapshot = value => value && typeof value === 'object' ? Object.freeze(Object.fromEntries(Object.entries({
  phase: ['guest_only', 'coexistence', 'account_only'].includes(value.phase) ? value.phase : undefined,
  guestPlayEnabled: typeof value.guestPlayEnabled === 'boolean' ? value.guestPlayEnabled : undefined,
  accountPlayEnabled: typeof value.accountPlayEnabled === 'boolean' ? value.accountPlayEnabled : undefined,
  accountServicesAvailable: typeof value.accountServicesAvailable === 'boolean' ? value.accountServicesAvailable : undefined,
  maintenance: typeof value.maintenance === 'boolean' ? value.maintenance : undefined,
}).filter(([, item]) => item !== undefined))) : undefined;

export const sanitizeGameplayEvent = input => {
  if (!input || typeof input !== 'object' || typeof input.type !== 'string') return null;
  const reason = normalizedReason(input.blockReason ?? input.reason ?? input.code);
  const event = Object.fromEntries(Object.entries({
    eventId: UUID.test(input.eventId ?? '') ? input.eventId : undefined,
    at: integer(input.at), type: input.type.slice(0, 64), gameId: scalar(input.gameId),
    action: actionSummary(input.action), legal: typeof input.legal === 'boolean' ? input.legal : undefined,
    admission: ['admitted', 'blocked', 'rejected', 'settled'].includes(input.admission) ? input.admission : undefined,
    blockReason: reason, noRequestSent: typeof input.noRequestSent === 'boolean' ? input.noRequestSent : undefined,
    commandId: id(input.commandId ?? input.clientCommandId), requestId: UUID.test(input.requestId ?? '') ? input.requestId : undefined,
    incidentId: UUID.test(input.incidentId ?? '') ? input.incidentId : undefined,
    recoveryEpisodeId: UUID.test(input.recoveryEpisodeId ?? input.episodeId ?? '') ? (input.recoveryEpisodeId ?? input.episodeId) : undefined,
    requestKind: ['apply', 'end-turn', 'reconcile', 'read', 'shared'].includes(input.requestKind) ? input.requestKind : undefined,
    status: Number.isInteger(input.status) && input.status >= 100 && input.status <= 599 ? input.status : undefined,
    result: ['started', 'blocked', 'accepted', 'rejected', 'failed', 'resolved', 'succeeded', 'terminal_failure'].includes(input.result) ? input.result : undefined,
    pendingCount: integer(input.pendingCount), eventSeq: integer(input.eventSeq ?? input.appliedEventSeq),
    gameplayRevision: integer(input.gameplayRevision), recoveryGeneration: integer(input.recoveryGeneration ?? input.generation),
    retry: integer(input.retry), policy: policySnapshot(input.policy),
  }).filter(([, value]) => value !== undefined));
  return Object.freeze(event);
};

const statusCopy = event => {
  if (!event) return 'No gameplay activity recorded on this page.';
  if (event.result === 'terminal_failure') return `Gameplay stopped: ${event.blockReason ?? 'unavailable'}.`;
  if (event.admission === 'blocked' || event.result === 'blocked') return `Gameplay is paused while ${event.blockReason === 'sync_recovering' ? 'the previous action is confirmed' : event.blockReason ?? 'recovery completes'}.`;
  if (event.result === 'accepted' || event.result === 'resolved') return 'The latest gameplay action is confirmed.';
  if (event.type.includes('recovery')) return 'Gameplay recovery is in progress.';
  return 'Gameplay is ready.';
};

export function createGameplayDiagnostics({ recovery = null, logger = console, verbose = false, limit = LIMIT, clock = Date.now, policy = null } = {}) {
  let retired = false, events = [];
  const maximum = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, LIMIT) : LIMIT;
  return Object.freeze({
    record(input) {
      if (retired) return null;
      try { recovery?.record?.(input); } catch {}
      const event = sanitizeGameplayEvent({ ...input, policy: input.policy ?? policy?.(), at: clock(), eventId: crypto.randomUUID() });
      if (!event) return null;
      events = [...events, event].slice(-maximum);
      const terminal = event.result === 'terminal_failure' || event.result === 'failed' && !event.type.includes('request');
      const warning = event.admission === 'blocked' || event.result === 'blocked' || event.type.includes('recovery') || event.status >= 400;
      const method = terminal ? 'error' : warning ? 'warn' : verbose ? 'info' : null;
      if (method) try { logger?.[method]?.(JSON.stringify({ event: 'gameplay', ...event })); } catch {}
      return event;
    },
    snapshot(gameId = null) { return Object.freeze(events.filter(event => !gameId || event.gameId === gameId)); },
    status(gameId = null) { return statusCopy(events.findLast(event => !gameId || event.gameId === gameId)); },
    flush: options => recovery?.flush?.(options),
    retire() { retired = true; try { recovery?.retire?.(); } catch {} },
  });
}
