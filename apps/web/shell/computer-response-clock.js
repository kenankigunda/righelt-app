import {COMPUTER_RESPONSE_LIMITS, DEFENSIVE_COMPUTER_RESPONSE_POLICY, computerDefenseNeedsTime, computerResponseMaximum} from '../generated/packages/shared-types/src/computer-response.js';
import {computerModelSearchPolicy} from '../generated/packages/shared-types/src/computer-play.js';
import {SUPPLY_POINTS} from '../generated/packages/game-engine/src/deterministic.js';
/** Host-owned uninterrupted actual-controller response. Optimistic preparation
 * spends this same clock; state changes never buy a fresh per-action budget. */
export function createComputerResponseClock({clock=()=>performance.now()}={}){
 let response=null;
 const sameScope=(a,b)=>a&&b&&a.gameId===b.gameId&&a.transport===b.transport&&a.accountGeneration===b.accountGeneration&&a.generation===b.generation&&a.modelId===b.modelId;
 const scope=context=>({gameId:context.game?.id,transport:context.transport,accountGeneration:context.accountGeneration,generation:context.game?.computer?.generation,modelId:context.game?.computer?.modelId});
 return {
  reset(){response=null;},
  observe(context,{controllerAuthoritative=true}={}){if(response&&(!sameScope(response.scope,scope(context))||!context.visible||!context.authenticated||context.game?.computer?.paused||context.game?.computer?.manual||context.game?.board?.state?.outcome?.status!=='ongoing'||(controllerAuthoritative&&context.game.board.state.sideToMove!==response.controller)))response=null;},
  forState(context,state){
   const key=scope(context),now=clock(),policy=computerModelSearchPolicy(key.modelId),defensive=policy===DEFENSIVE_COMPUTER_RESPONSE_POLICY;
   if(!response||!sameScope(response.scope,key)||response.controller!==state.sideToMove)response={scope:key,controller:state.sideToMove,startedAt:now,deadline:now+COMPUTER_RESPONSE_LIMITS.responseMilliseconds,localIndex:0,extended:false};
   if(defensive&&!response.extended&&now<response.deadline&&computerDefenseNeedsTime(state,SUPPLY_POINTS[state.sideToMove])){response.extended=true;response.deadline=response.startedAt+computerResponseMaximum(policy,true);}
   return {deadline:response.deadline,localIndex:response.localIndex,remainingMilliseconds:Math.max(0,response.deadline-clock()),controller:response.controller,...(defensive?{extended:response.extended}:{})};
  },
  accepted(context,before,after){
   if(!response||!sameScope(response.scope,scope(context))||before.sideToMove!==response.controller)return;
   // Missing optimistic metadata cannot replenish an already admitted response.
   if(!after){response.localIndex++;return;}
   if(after.outcome?.status!=='ongoing'||after.sideToMove!==before.sideToMove){response=null;return;}
   response.localIndex++;
  },
  live(deadline){return deadline===undefined||clock()<deadline;},
 };
}
