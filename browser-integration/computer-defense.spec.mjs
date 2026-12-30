import {test,expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {createInitialGame,applyServerAction,applyAcceptedAutomaticEnding,getSeatForSide} from '../packages/api-handler/src/shell-live-core.ts';
import {deterministicStateHash,validateAction} from '../packages/game-engine/src/index.ts';
import {getTurnOwnerSideForState} from '../packages/shared-types/src/shell-live-turn.js';
const retained=JSON.parse(await readFile(new URL('../packages/computer-player/tests/evidence/production-defense-20261229.json',import.meta.url),'utf8'));

test.beforeEach(async({page,browserName})=>{
 test.skip(browserName!=='chromium','Focused actual-worker proof; stable PR browser contracts cover other native semantics.');
 await page.goto('/browser-integration/support/computer-defense.html');
 await page.waitForFunction(()=>window.fixtureReady);
});

test('actual defensive worker completes its retained plan under late-response pressure',async({page},info)=>{
 await page.setViewportSize({width:390,height:844});
 const game=createInitialGame({gameId:'native-defense-proof',identityId:'owner',selfPlayMode:true});
 game.board.state=structuredClone(retained.supply.state);
 game.turns[0].index=game.board.state.turnIndex;game.turns[0].playerSeat=getSeatForSide(game.board.state.sideToMove);
 let accepted=0;
 await page.exposeFunction('acceptDefenseAction',payload=>{
  expect(deterministicStateHash(payload.state)).toBe(deterministicStateHash(game.board.state));
  const before=structuredClone(game.board.state),action=payload.action;
  expect(validateAction(before,action).ok).toBe(true);
  const clientCommandId=`defense-browser-${++accepted}`;
  const result=applyServerAction(game,action,undefined,clientCommandId);expect(result.ok).toBe(true);
  applyAcceptedAutomaticEnding(game,action,result,{clientCommandId,eventSeq:accepted,gameplayRevision:accepted,actorSide:before.sideToMove,turnOwnerSide:getTurnOwnerSideForState(before),turnIndex:before.turnIndex});
  return game.board.state;
 });
 const pending=page.evaluate(async initial=>{
  const {DEFENSIVE_2026_COMPUTER_MODEL}=await import('/apps/web/generated/packages/shared-types/src/computer-play.js');
  const {createComputerResponseClock}=await import('/apps/web/shell/computer-response-clock.js');
  const runtime=window.createDefenseRuntime(),modelId=DEFENSIVE_2026_COMPUTER_MODEL.id;
  try{
   await runtime.prepare(modelId);
   let state=initial;const context={game:{id:'native-defense-proof',computer:{modelId,generation:1},board:{state}},transport:{},accountGeneration:1,visible:true,authenticated:true};
   const clock=createComputerResponseClock(),original=clock.forState(context,state),results=[];
   window.defenseWorking=true;
   for(let i=0;i<4&&state.sideToMove==='P2'&&state.outcome.status==='ongoing';i++){
    const budget=clock.forState(context,state);
    if(budget.deadline!==original.deadline)throw Error('Response clock replenished');
    // The caller may tighten its remaining budget. Later requests deliberately
    // exercise the real worker's prepared fallback with only400ms available.
    const remainingMilliseconds=i?Math.min(400,budget.remainingMilliseconds):budget.remainingMilliseconds;
    const response=await runtime.compute({gameId:context.game.id,gameplayRevision:i,state,modelId,profile:'horus',seed:107+i,controlGeneration:1,responseBudget:{remainingMilliseconds,localIndex:i,extended:budget.extended}});
    if(response.result.status!=='ready')throw Error('Defensive worker did not complete');
    const next=await window.acceptDefenseAction({state,action:response.result.action});
    results.push({action:response.result.action,reason:response.result.reason,simulations:response.result.simulations,completion:response.result.legalCompletion,planSteps:response.result.defensivePlan?.steps.length??0});
    clock.accepted(context,state,next);state=next;context.game.board.state=state;
   }
   return {state,results,deadline:original.deadline,finishedAt:performance.now(),extended:original.extended};
  }finally{runtime.cancel('native-defense-proof-complete');window.defenseWorking=false;}
 },retained.supply.state);
 await page.waitForFunction(()=>window.defenseWorking);
 await page.getByRole('button',{name:'Check controls',exact:true}).click();
 await expect(page.getByRole('status')).toHaveText('Controls responsive');
 const observed=await pending;
 console.info('Native defensive response',JSON.stringify(observed.results));
 expect(observed.extended).toBe(true);expect(observed.finishedAt).toBeLessThan(observed.deadline);
 expect(observed.results[0].planSteps).toBeGreaterThan(1);
 expect(observed.results.slice(1).every(r=>r.completion?.kind==='retained-defensive-witness')).toBe(true);
 expect(observed.state.sideToMove).toBe('P1');expect(observed.state.continuation).toBeNull();
 expect(observed.state.outcome.status).toBe('ongoing');expect(validateAction(observed.state,retained.supply.threat).ok).toBe(false);
 expect(game.moves.length).toBeGreaterThan(0);expect(accepted).toBe(observed.results.length);
 await info.attach('native-defense-response',{contentType:'application/json',body:JSON.stringify({...observed,state:{outcome:observed.state.outcome,sideToMove:observed.state.sideToMove}})});
});

test('native Interrupt retires a real defensive worker without admitting its later result',async({page})=>{
 const pending=page.evaluate(async state=>{
  const {DEFENSIVE_2026_COMPUTER_MODEL}=await import('/apps/web/generated/packages/shared-types/src/computer-play.js');
  const runtime=window.createDefenseRuntime(),modelId=DEFENSIVE_2026_COMPUTER_MODEL.id;
  await runtime.prepare(modelId);window.defenseWorking=true;
  try{await runtime.compute({gameId:'cancel-defense',gameplayRevision:1,state,modelId,profile:'horus',seed:107,controlGeneration:1,responseBudget:{remainingMilliseconds:30000,localIndex:0,extended:true}});return {resolved:true};}
  catch(error){return {error:error.message,retired:runtime.worker===null,plan:runtime.defensePlan};}
  finally{window.defenseWorking=false;runtime.cancel('cancel-proof-complete');}
 },retained.supply.state);
 await page.waitForFunction(()=>window.defenseWorking);
 await page.getByRole('button',{name:'Interrupt',exact:true}).click();
 await expect(page.getByRole('status')).toHaveText('Interrupted');
 expect(await pending).toEqual({error:'interrupted',retired:true,plan:null});
});
