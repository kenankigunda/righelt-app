/** Shared live-response limits, separate from the frozen model encoding. */
export const FAST_COMPUTER_RESPONSE_POLICY = 'fast500-v1';
export const DEFENSIVE_COMPUTER_RESPONSE_POLICY = 'defense30-v1';
export const COMPUTER_RESPONSE_LIMITS = Object.freeze({
    responseMilliseconds: 15_000,
    laterRushSearchMilliseconds: 500,
    finalizationReserveMilliseconds: 50,
    rushCompletionReserveMilliseconds: 500,
});
export const DEFENSIVE_RESPONSE_MAX_MILLISECONDS = 30_000;
export const DEFENSIVE_RESPONSE_MAX_ACTIONS = 24;
export const DEFENSIVE_SEARCH_SCOPE_VERSION = 'full-response-v1';
/** Budget cue only, never a legality or safety proof. Coordinates come from the
 * engine's authoritative supply-point map rather than a duplicated board rule. */
export function computerDefenseNeedsTime(state, supplyPoint) {
    const commander = state.pieces?.find(piece => piece.owner === state.sideToMove && piece.kind === 'commander');
    if (!commander)
        return false;
    if (!commander.supplied)
        return true;
    const close = (a, b) => Math.max(Math.abs(a.row - b.row), Math.abs(a.col - b.col)) <= 2;
    return state.pieces.some(piece => piece.owner !== state.sideToMove && (close(piece.position, supplyPoint) || close(piece.position, commander.position)));
}
export function computerResponseMaximum(policy, extended = false) {
    return policy === DEFENSIVE_COMPUTER_RESPONSE_POLICY && extended ? DEFENSIVE_RESPONSE_MAX_MILLISECONDS : COMPUTER_RESPONSE_LIMITS.responseMilliseconds;
}
/** Convert the host's remaining duration into this worker's monotonic clock. */
export function computerSearchDeadline({ remainingMilliseconds, localIndex, rush, now, policy = FAST_COMPUTER_RESPONSE_POLICY, extended = false }) {
    if (![FAST_COMPUTER_RESPONSE_POLICY, DEFENSIVE_COMPUTER_RESPONSE_POLICY].includes(policy) || typeof extended !== 'boolean' || !Number.isFinite(remainingMilliseconds) || remainingMilliseconds <= 0 || remainingMilliseconds > computerResponseMaximum(policy, extended) || !Number.isSafeInteger(localIndex) || localIndex < 0 || !Number.isFinite(now))
        throw new Error('computer_response_budget');
    const responseDeadline = now + remainingMilliseconds;
    const searchDeadline = policy === FAST_COMPUTER_RESPONSE_POLICY && localIndex > 0 && rush
        ? Math.min(responseDeadline - COMPUTER_RESPONSE_LIMITS.finalizationReserveMilliseconds, now + COMPUTER_RESPONSE_LIMITS.laterRushSearchMilliseconds)
        : responseDeadline;
    return { responseDeadline, searchDeadline };
}
/** Optional local cutoff cannot cancel a still-live prepared completion. */
export function computerResponseAbortDelay(responseDeadline, now) {
    if (!Number.isFinite(responseDeadline) || !Number.isFinite(now))
        throw new Error('computer_response_budget');
    return Math.max(1, responseDeadline - now);
}
