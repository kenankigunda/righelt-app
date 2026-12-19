import {getTurnOwnerSideForState} from '../../shared-types/src/shell-live-turn.js';
import {isTerminalOutcome} from '../../shared-types/src/engine';
import type {GameState} from './types';
import type {RemovalEvent} from './removals';
import type {AcknowledgedPushFrame} from './terminal-push-frame';
import {proveRelevantContinuation} from './early-ending-proof';
import {probeIncomingTurnImmobility} from './incoming-turn-immobility';
type PlayerId=GameState['sideToMove'];

export type ActionEndingCause =
  | {kind:'commander-settlement';reason:string}
  | {kind:'relevant-continuation-finality'}
  | {kind:'incoming-turn-immobility';incomingSide:PlayerId};
export type ActionEndingEvidence = {
  kind:'verified-terminal'|'unchanged'|'unknown';
  source:'commander-settlement'|'relevant-continuation'|'incoming-turn-immobility'|'outside-ending';
  reason?:string;
};
export type ActionEndingContext = {
  /** BEFORE-action owner, which may differ from the Retreat controller. */
  turnOwnerSide:PlayerId;
  /** Established by the actual legal transition, not inferred from an arbitrary board. */
  turnSettled:boolean;
  /** Only an acknowledged caller may supply this. Predictors never fabricate an ID. */
  push?:AcknowledgedPushFrame;
  maxExpansions?:number;
};
export type ActionEndingEvaluation = {
  state:GameState;cause:ActionEndingCause|null;additionalRemovals:RemovalEvent[];evidence:ActionEndingEvidence;
};

/** Only call with the result of this actual simulated legal action. This is a
 * prediction context, never accepted Push provenance or database authority. */
export function endingContextForTransition(before:GameState,after:GameState):ActionEndingContext {
  return {turnOwnerSide:getTurnOwnerSideForState(before),turnSettled:!after.continuation&&after.turnIndex===before.turnIndex+1};
}

/** Clone-only physics/finality assessment. Never authorizes a write, creates
 * accepted provenance, changes history, or settles a database transaction. */
export function evaluateActionEnding(state:GameState,context:ActionEndingContext):ActionEndingEvaluation {
  if(context.turnOwnerSide!=='P1'&&context.turnOwnerSide!=='P2')throw TypeError('Invalid original turn owner');
  const unchanged=(evidence:ActionEndingEvidence):ActionEndingEvaluation=>({state,cause:null,additionalRemovals:[],evidence});
  if(isTerminalOutcome(state.outcome.status))return {state,cause:{kind:'commander-settlement',reason:state.outcome.reason??'commander_outcome'},additionalRemovals:[],evidence:{kind:'verified-terminal',source:'commander-settlement'}};
  if(state.continuation){
    const proof=proveRelevantContinuation(state,context.turnOwnerSide,{push:context.push,maxExpansions:context.maxExpansions});
    if(proof.kind!=='proven-terminal')return unchanged({kind:proof.kind==='unknown'?'unknown':'unchanged',source:'relevant-continuation',reason:proof.reason});
    const settlement=proof.settlement;
    if(settlement.kind!=='settled'||!settlement.persistable||settlement.frame.occupancy.outcome.status!==proof.candidateOutcome.status)return unchanged({kind:'unknown',source:'relevant-continuation',reason:'unpersistable-settlement'});
    return {state:structuredClone(settlement.frame.occupancy),cause:{kind:'relevant-continuation-finality'},additionalRemovals:structuredClone(settlement.removals),evidence:{kind:'verified-terminal',source:'relevant-continuation'}};
  }
  if(context.turnSettled){
    const incoming=probeIncomingTurnImmobility(state,{kind:'ordinary-incoming-live-turn',incomingSide:state.sideToMove,turnIndex:state.turnIndex},{maxExpansions:context.maxExpansions});
    if(incoming.kind!=='incoming-loss')return unchanged({kind:incoming.kind==='unknown'?'unknown':'unchanged',source:'incoming-turn-immobility',...('reason'in incoming?{reason:incoming.reason}:{})});
    const next=structuredClone(state);next.outcome={status:incoming.winner==='P1'?'p1_win':'p2_win',reason:`${incoming.incomingSide.toLowerCase()}_incoming_turn_immobility`};
    return {state:next,cause:{kind:'incoming-turn-immobility',incomingSide:incoming.incomingSide},additionalRemovals:[],evidence:{kind:'verified-terminal',source:'incoming-turn-immobility'}};
  }
  return unchanged({kind:'unchanged',source:'outside-ending'});
}
