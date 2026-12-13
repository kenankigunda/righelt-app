import {evaluateActionEnding,endingContextForTransition,type ActionEndingEvidence} from '../../game-engine/src/action-ending';
import {MAX_ENGINE_OPERATION_EXPANSIONS, withEngineComputationGuard} from '../../game-engine/src/index';
import type {Action} from '../../shared-types/src/engine';
import {encodeState, experimentConfig, scanLegalActions} from './representation';
import {selectMove, type Evaluator, type SearchRequest, type SearchResult} from './search';
import {terminalValue, transition} from './transition';

/** Exact physical singleton shortcut. It proves legality, never reply safety.
 * The shared shell/API still owns admission, automatic closure and history. */
export async function selectFastMove(request: SearchRequest, evaluator: Evaluator): Promise<SearchResult & {automaticEnding?:ActionEndingEvidence;nextStateAuthority?:"native-prediction"}> {
  // Training exploration and malformed limits retain the stock entry contract.
  if(request.rootExploration || !Number.isSafeInteger(request.seed) || !Number.isSafeInteger(request.simulations??experimentConfig.search.selfPlaySimulations) || (request.simulations??experimentConfig.search.selfPlaySimulations)<1 || !Number.isSafeInteger(request.maxNodes??experimentConfig.search.maxNodes) || (request.maxNodes??experimentConfig.search.maxNodes)<1 || (request.maxNodes??experimentConfig.search.maxNodes)>experimentConfig.search.maxNodes || (request.maxEngineExpansions!==undefined&&(!Number.isSafeInteger(request.maxEngineExpansions)||request.maxEngineExpansions<1||request.maxEngineExpansions>MAX_ENGINE_OPERATION_EXPANSIONS)) || !Number.isFinite(request.temperature??0) || (request.temperature??0)<0 || !Number.isFinite(request.maxValueGap??0) || (request.maxValueGap??0)<0 || (request.deadlineMs!==undefined&&!Number.isFinite(request.deadlineMs)) || (request.decisionCache!==undefined&&typeof request.decisionCache!=='boolean')) return selectMove(request,evaluator);
  const began = performance.now();
  const evidence = {attempted:true, complete:true, unknown:0, checked:0, indices:[] as number[], used:false, modelForwards:0, mctsSimulations:0, fabricatedVisits:false, reason:null as string|null};
  const budget = {perOperationLimit:request.maxEngineExpansions??MAX_ENGINE_OPERATION_EXPANSIONS, peakExpansions:0, totalExpansions:0, limitReached:false};
  const live = () => { if (request.signal?.aborted || (request.deadlineMs !== undefined && performance.now() >= request.deadlineMs)) throw Error('computer_response_budget'); };
  const bounded = <T>(fn:()=>T):T => {let used=0; return withEngineComputationGuard(expansion=>{live(); if(expansion){if(used>=budget.perOperationLimit){budget.limitReached=true;throw Error('engine-operation-limit');}used++;budget.totalExpansions++;budget.peakExpansions=Math.max(budget.peakExpansions,used);}},fn);};
  try {
    live();
    if(request.state.outcome.status!=='ongoing')throw Error('non-ongoing');
    const actions: [number,Action][]=[];
    try { bounded(()=>scanLegalActions(request.state,operation=>{live();return operation();},(index,action,legal)=>{
      if(legal===undefined){evidence.complete=false;evidence.unknown++;}else evidence.checked++;
      if(legal){actions.push([index,action]);evidence.indices.push(index);}
    })); } catch(error) {evidence.complete=false;evidence.unknown++;throw error;} live();
    if(!evidence.complete||evidence.unknown||actions.length!==1)throw Error('not-complete-native-singleton');
    const [index,action]=actions[0];evidence.modelForwards++;
    const evaluation=await evaluator(encodeState(request.state),{state:request.state,legalActions:new Map(actions),signal:request.signal});live();
    if(!Number.isFinite(evaluation.value)||Math.abs(evaluation.value)>1||evaluation.policyLogits.length!==experimentConfig.actionCount||!Array.from(evaluation.policyLogits).every(Number.isFinite))throw Error('Invalid model output');
    const ending=bounded(()=>{
      const core=transition(request.state,action);
      // This exact legal edge establishes the incoming context. No hypothetical
      // side swap or fabricated acknowledged Push frame supplies it.
      return evaluateActionEnding(core,endingContextForTransition(request.state,core));
    });live();
    const nextState=ending.state;
    const truth=terminalValue(nextState);
    return {status:'ready',action,actionIndex:index,nextState,legality:{complete:true,checked:evidence.checked,unknown:0,indices:[index]},value:truth??evaluation.value,
      policy:[{index,probability:1}],policyMask:true,reason:'native-complete-singleton',fallback:null,
      actions:[{executable:true,index,visits:0,prior:1,policyLogit:evaluation.policyLogits[index],value:null,immediate:truth===undefined?'incomplete':truth===0?'eligible':truth===(request.state.sideToMove==='P1'?1:-1)?'win':'losing',tactical:'incomplete'}],
      seed:request.seed,nodes:1,simulations:0,elapsedMs:performance.now()-began,engineBudget:budget,stopped:'complete',singletonFast:{...evidence,used:true},automaticEnding:ending.evidence,nextStateAuthority:'native-prediction',valueSource:truth===undefined?'root-model-absolute-P1':'exact-next-terminal-absolute-P1'};
  }catch(error){evidence.reason=error instanceof Error?error.message:'singleton-incomplete';}
  const result=await selectMove(request,evaluator);
  return {...result,singletonFast:evidence};
}
