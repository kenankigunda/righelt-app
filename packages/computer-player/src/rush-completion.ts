import {deterministicStateHash,physicalStateHash,validateAction,withEngineComputationGuard,MAX_ENGINE_OPERATION_EXPANSIONS,EngineComputationLimit} from '../../game-engine/src/index';
import {evaluateActionEnding,endingContextForTransition,type ActionEndingEvidence} from '../../game-engine/src/action-ending';
import {COMPUTER_RESPONSE_LIMITS} from '../../shared-types/src/computer-response';
import type {Action,GameState} from '../../shared-types/src/engine';
import {encodeAction} from './representation';
import {transition,terminalValue} from './transition';
import type {SearchRequest,SearchResult} from './search';

export type DefensiveContinuation = {beforeHash:string;originHash:string;action:Action};
export type FastSearchRequest = SearchRequest & {responseDeadlineMs?:number;defensiveContinuation?:DefensiveContinuation};
type Budget={perOperationLimit:number;peakExpansions:number;totalExpansions:number;limitReached:boolean};
export type LegalCompletionResult={
  status:'ready';reason:'native-legal-completion';action:Action;actionIndex:number;nextState:GameState;nextStateAuthority:'native-prediction';
  value:number|null;valueSource:'not-evaluated'|'exact-next-terminal-absolute-P1';policy:[];policyMask:false;fallback:null;actions:[];
  seed:number;nodes:number;simulations:number;elapsedMs:number;engineBudget:Budget;stopped:'complete'|'deadline'|'node-limit';
  automaticEnding:ActionEndingEvidence;
  legalCompletion:{kind:'validated-rush-end-turn'|'retained-defensive-witness';beforeHash:string;originHash?:string;inventoryComplete:false;selectionBasis:'native-legality'|'retained-defense-and-native-legality';optionalSearch:null|{status:SearchResult['status'];reason:SearchResult['reason'];nodes:number;simulations:number;stopped:SearchResult['stopped']}};
};
export type FastSearchResult = (SearchResult & {automaticEnding?:ActionEndingEvidence;nextStateAuthority?:'native-prediction'}) | LegalCompletionResult;
type PreparedCompletion={beforeHash:string;originHash?:string;action:Action;nextState:GameState;ending:ActionEndingEvidence;budget:Budget;startedAt:number};
class CompletionUnavailable extends Error {}

/** Local search may stop while the shared response is still live. Hard
 * cancellation and expiry remain binding for every completion dispatch. */
export function requireCompletionTime(request:FastSearchRequest):void {
  if(request.signal?.aborted){const error=new Error('Search aborted');error.name='AbortError';throw error;}
  if(request.responseDeadlineMs===undefined||!Number.isFinite(request.responseDeadlineMs)||performance.now()>=request.responseDeadlineMs)throw Error('computer_response_budget');
}

/** Keep optional work away from a prepared response completion. Required
 * continuation work retains its existing search allowance. */
export function rushCompletionSearchDeadline(request:FastSearchRequest,prepared:boolean):number {
  const hard=request.responseDeadlineMs!;
  return Math.min(request.deadlineMs??hard,prepared?hard-COMPUTER_RESPONSE_LIMITS.rushCompletionReserveMilliseconds:hard);
}

/** Prepare only a currently legal Rush End Turn. This is one chosen native
 * edge, not a legal inventory, reply-safety proof or required-chain planner. */
export function prepareRushCompletion(request:FastSearchRequest):PreparedCompletion|null {
  requireCompletionTime(request);
  const witness=request.defensive?request.defensiveContinuation:undefined;
  if(request.state.outcome.status!=='ongoing'||(!witness&&request.state.continuation?.type!=='rush'))return null;
  const startedAt=performance.now(),stop=startedAt+Math.min(COMPUTER_RESPONSE_LIMITS.finalizationReserveMilliseconds,Math.max(0,(request.responseDeadlineMs!-startedAt)/2));
  const budget:Budget={perOperationLimit:request.maxEngineExpansions??MAX_ENGINE_OPERATION_EXPANSIONS,peakExpansions:0,totalExpansions:0,limitReached:false};
  const check=()=>{requireCompletionTime(request);if(performance.now()>=stop)throw new CompletionUnavailable('completion-preparation-budget');};
  const bounded=<T>(fn:()=>T):T=>{let used=0;return withEngineComputationGuard(expansion=>{check();if(expansion){if(used>=budget.perOperationLimit){budget.limitReached=true;throw new CompletionUnavailable('completion-engine-limit');}used++;budget.totalExpansions++;budget.peakExpansions=Math.max(budget.peakExpansions,used);}},fn);};
  const before=structuredClone(request.state),beforeHash=deterministicStateHash(before),action:Action=witness?.action??{type:'end_turn'};
  if(witness&&(witness.beforeHash!==physicalStateHash(before)||!/^[a-f0-9]{64}$/.test(witness.originHash)))throw Error('stale_defensive_witness');
  try{
    if(!bounded(()=>validateAction(before,action)).ok){if(witness)throw Error('invalid_defensive_witness');return null;}
    const core=bounded(()=>transition(before,action));
    const ending=bounded(()=>evaluateActionEnding(core,endingContextForTransition(before,core)));check();
    return {beforeHash,...(witness?{originHash:witness.originHash}:{}),action,nextState:ending.state,ending:ending.evidence,budget,startedAt};
  }catch(error){if(error instanceof CompletionUnavailable||error instanceof EngineComputationLimit)return null;throw error;}
}

export function dispatchRushCompletion(prepared:PreparedCompletion,request:FastSearchRequest,optional?:SearchResult):LegalCompletionResult {
  requireCompletionTime(request);
  if(deterministicStateHash(request.state)!==prepared.beforeHash)throw Error('stale_completion_state');
  requireCompletionTime(request);
  const truth=terminalValue(prepared.nextState),other=optional?.engineBudget;
  return {status:'ready',reason:'native-legal-completion',action:prepared.action,actionIndex:encodeAction(prepared.action),nextState:prepared.nextState,nextStateAuthority:'native-prediction',
    value:truth??null,valueSource:truth===undefined?'not-evaluated':'exact-next-terminal-absolute-P1',policy:[],policyMask:false,fallback:null,actions:[],seed:request.seed,
    nodes:optional?.nodes??0,simulations:optional?.simulations??0,elapsedMs:performance.now()-prepared.startedAt,stopped:optional?.stopped??'deadline',
    engineBudget:{...prepared.budget,totalExpansions:prepared.budget.totalExpansions+(other?.totalExpansions??0),peakExpansions:Math.max(prepared.budget.peakExpansions,other?.peakExpansions??0),limitReached:prepared.budget.limitReached||Boolean(other?.limitReached)},automaticEnding:prepared.ending,
    legalCompletion:{kind:prepared.originHash?'retained-defensive-witness':'validated-rush-end-turn',beforeHash:prepared.beforeHash,...(prepared.originHash?{originHash:prepared.originHash}:{}),inventoryComplete:false,selectionBasis:prepared.originHash?'retained-defense-and-native-legality':'native-legality',optionalSearch:optional?{status:optional.status,reason:optional.reason,nodes:optional.nodes,simulations:optional.simulations,stopped:optional.stopped}:null}};
}
