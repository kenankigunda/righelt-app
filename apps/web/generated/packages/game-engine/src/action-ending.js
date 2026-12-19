import { getTurnOwnerSideForState } from '../../shared-types/src/shell-live-turn.js';
import { isTerminalOutcome } from '../../shared-types/src/engine.js';
import { proveRelevantContinuation } from './early-ending-proof.js';
import { probeIncomingTurnImmobility } from './incoming-turn-immobility.js';
/** Only call with the result of this actual simulated legal action. This is a
 * prediction context, never accepted Push provenance or database authority. */
export function endingContextForTransition(before, after) {
    return { turnOwnerSide: getTurnOwnerSideForState(before), turnSettled: !after.continuation && after.turnIndex === before.turnIndex + 1 };
}
/** Clone-only physics/finality assessment. Never authorizes a write, creates
 * accepted provenance, changes history, or settles a database transaction. */
export function evaluateActionEnding(state, context) {
    if (context.turnOwnerSide !== 'P1' && context.turnOwnerSide !== 'P2')
        throw TypeError('Invalid original turn owner');
    const unchanged = (evidence) => ({ state, cause: null, additionalRemovals: [], evidence });
    if (isTerminalOutcome(state.outcome.status))
        return { state, cause: { kind: 'commander-settlement', reason: state.outcome.reason ?? 'commander_outcome' }, additionalRemovals: [], evidence: { kind: 'verified-terminal', source: 'commander-settlement' } };
    if (state.continuation) {
        const proof = proveRelevantContinuation(state, context.turnOwnerSide, { push: context.push, maxExpansions: context.maxExpansions });
        if (proof.kind !== 'proven-terminal')
            return unchanged({ kind: proof.kind === 'unknown' ? 'unknown' : 'unchanged', source: 'relevant-continuation', reason: proof.reason });
        const settlement = proof.settlement;
        if (settlement.kind !== 'settled' || !settlement.persistable || settlement.frame.occupancy.outcome.status !== proof.candidateOutcome.status)
            return unchanged({ kind: 'unknown', source: 'relevant-continuation', reason: 'unpersistable-settlement' });
        return { state: structuredClone(settlement.frame.occupancy), cause: { kind: 'relevant-continuation-finality' }, additionalRemovals: structuredClone(settlement.removals), evidence: { kind: 'verified-terminal', source: 'relevant-continuation' } };
    }
    if (context.turnSettled) {
        const incoming = probeIncomingTurnImmobility(state, { kind: 'ordinary-incoming-live-turn', incomingSide: state.sideToMove, turnIndex: state.turnIndex }, { maxExpansions: context.maxExpansions });
        if (incoming.kind !== 'incoming-loss')
            return unchanged({ kind: incoming.kind === 'unknown' ? 'unknown' : 'unchanged', source: 'incoming-turn-immobility', ...('reason' in incoming ? { reason: incoming.reason } : {}) });
        const next = structuredClone(state);
        next.outcome = { status: incoming.winner === 'P1' ? 'p1_win' : 'p2_win', reason: `${incoming.incomingSide.toLowerCase()}_incoming_turn_immobility` };
        return { state: next, cause: { kind: 'incoming-turn-immobility', incomingSide: incoming.incomingSide }, additionalRemovals: [], evidence: { kind: 'verified-terminal', source: 'incoming-turn-immobility' } };
    }
    return unchanged({ kind: 'unchanged', source: 'outside-ending' });
}
