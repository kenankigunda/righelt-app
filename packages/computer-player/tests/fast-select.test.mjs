import {proveRelevantContinuation} from '../../game-engine/src/early-ending-proof.ts';
import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {selectFastMove} from '../src/fast-select.ts';import {transition} from '../src/transition.ts';import {createInitialState,resolveToStability,validateAction,withEngineComputationObserver} from '../../game-engine/src/index.ts';
const fixture=JSON.parse(readFileSync(new URL('./fixtures/physical-singleton-follow.json',import.meta.url)));
const physics=s=>{const copy=structuredClone(s);delete copy.artifacts;if(copy.terminalDisplacement==null)delete copy.terminalDisplacement;copy.pieces.sort((a,b)=>a.id.localeCompare(b.id));return copy;};
test('native-complete singleton uses one finite model value, no MCTS or fabricated visits, actual Follow retained',async()=>{let calls=0;const result=await selectFastMove({state:fixture.beforeState,seed:7,simulations:128,temperature:.1,maxValueGap:.01,decisionCache:false},async(input,context)=>{calls++;assert.equal(input.length,4600);assert.equal(context.legalActions.size,1);return {policyLogits:new Float32Array(2801),value:.375};});assert.equal(result.status,'ready');assert.deepEqual(result.action,{type:'follow',actorId:'U2-1',from:{row:4,col:3},to:{row:5,col:3}});assert.deepEqual(result.action,fixture.expectedAction);assert.deepEqual(physics(result.nextState),physics(fixture.expectedAfterState));assert.equal(result.value,.375,'P2 controller does not negate absolute-P1 model value');assert.equal(result.valueSource,'root-model-absolute-P1');assert.equal(calls,1);assert.equal(result.simulations,0);assert.equal(result.actions[0].visits,0);assert.equal(result.actions[0].immediate,'incomplete');assert.equal(result.singletonFast.used,true);assert.equal(result.legality.complete,true);});
test('ordinary multi-action root keeps stock selection instead of pretending the best-scanned action is forced',async()=>{const result=await selectFastMove({state:resolveToStability(createInitialState()),seed:7,simulations:1,maxNodes:1},async()=>({policyLogits:new Float32Array(2801),value:0}));assert.equal(result.singletonFast.used,false);assert.ok(result.singletonFast.indices.length>1);});
test('unknown scan, cancellation and corrupt root value cannot qualify a physical singleton',async()=>{const abort=new AbortController();await assert.rejects(selectFastMove({state:fixture.beforeState,seed:1,signal:abort.signal},async()=>{abort.abort();return {policyLogits:new Float32Array(2801),value:.2};}),{name:'AbortError'});await assert.rejects(selectFastMove({state:fixture.beforeState,seed:1},async()=>({policyLogits:new Float32Array(2801),value:Infinity})),/model output/);const result=await selectFastMove({state:fixture.beforeState,seed:1,maxEngineExpansions:1,simulations:1},async()=>({policyLogits:new Float32Array(2801),value:0}));assert.equal(result.singletonFast.used,false);assert.equal(result.singletonFast.complete,false);assert.ok(result.singletonFast.unknown>0);});

test('exposed Follow shares verified API finality while stock core transition stays ongoing',async()=>{
 const f=JSON.parse(readFileSync(new URL('./fixtures/physical-singleton-terminal-follow.json',import.meta.url)));
 assert.equal(transition(f.beforeState,f.expectedAction).outcome.status,'ongoing','legacy stock transition remains unchanged');
 let forwards=0;const result=await selectFastMove({state:f.beforeState,seed:7,simulations:128,temperature:.1,maxValueGap:.01,decisionCache:false},async()=>{forwards++;return {policyLogits:new Float32Array(2801),value:.375};});
 assert.equal(result.status,'ready');assert.deepEqual(result.action,{type:'follow',actorId:'U1-17',from:{row:5,col:3},to:{row:5,col:2}});assert.deepEqual(physics(result.nextState),physics(f.expectedAfterState));assert.deepEqual(result.nextState.outcome,{status:'p1_win',reason:'p2_commander_destroyed'});assert.equal(result.value,1);assert.equal(result.valueSource,'exact-next-terminal-absolute-P1');assert.equal(forwards,1);assert.equal(result.simulations,0);assert.deepEqual(result.automaticEnding,{kind:'verified-terminal',source:'relevant-continuation'});assert.equal(result.nextStateAuthority,'native-prediction');
});

// This is one prospective counterpart, not a claim of general symmetry. The
// unchanged native rule proof MUST qualify its legal terminal strategy first.
function terminalFollowCounterpart(source){
 const side=s=>s==='P1'?'P2':s==='P2'?'P1':(()=>{throw Error('Unsupported owner');})();
 const id=s=>s==='C1'?'C2':s==='C2'?'C1':/^U[12]-/.test(s)?s.replace(/^U([12])-/,(_,n)=>`U${n==='1'?'2':'1'}-`):(()=>{throw Error('Unsupported piece ID');})();
 const point=p=>({row:9-p.row,col:9-p.col});
 const action=a=>({...a,...(a.actorId?{actorId:id(a.actorId)}:{}),...(a.targetId?{targetId:id(a.targetId)}:{}),...(a.from?{from:point(a.from)}:{}),...(a.to?{to:point(a.to)}:{})});
 const state=input=>{
  assert.equal(input.terminalDisplacement,undefined,'No acknowledged Push provenance may be synthesized');
  const out=structuredClone(input);delete out.artifacts;out.sideToMove=side(input.sideToMove);out.turnIndex=input.turnIndex+1;
  out.pieces=input.pieces.map(p=>({...p,id:id(p.id),owner:side(p.owner),position:point(p.position)}));
  if(out.continuation){const c=out.continuation;for(const key of Object.keys(c))assert.ok(['type','owner','attackerOwner','phase','followPoint','pushedPieceId','followGroupPieceIds','rushedPieceIds','rushChainPieceIds','frozenOwner','frozenPieceStatesById','chainLength'].includes(key),'Unmapped continuation field');
   for(const k of ['owner','attackerOwner','frozenOwner'])if(c[k])c[k]=side(c[k]);
   if(c.followPoint)c.followPoint=point(c.followPoint);if(c.pushedPieceId)c.pushedPieceId=id(c.pushedPieceId);
   for(const k of ['followGroupPieceIds','rushedPieceIds','rushChainPieceIds'])if(c[k])c[k]=c[k].map(id);
   if(c.frozenPieceStatesById)c.frozenPieceStatesById=Object.fromEntries(Object.entries(c.frozenPieceStatesById).map(([key,value])=>[id(key),value]));
  }
  out.outcome={...input.outcome,status:input.outcome.status==='p1_win'?'p2_win':input.outcome.status==='p2_win'?'p1_win':input.outcome.status,...(input.outcome.reason?{reason:input.outcome.reason.replace(/^p([12])_/,(_,n)=>`p${n==='1'?'2':'1'}_`)}:{})};return out;
 };return {beforeState:state(source.beforeState),expectedAction:action(source.expectedAction),expectedAfterState:state(source.expectedAfterState)};
}
test('native-qualified P2 terminal Follow overrides positive root-model estimate with literal -1',async()=>{
 const original=JSON.parse(readFileSync(new URL('./fixtures/physical-singleton-terminal-follow.json',import.meta.url))),f=terminalFollowCounterpart(original);
 assert.equal(f.beforeState.sideToMove,'P2');assert.equal(f.beforeState.turnIndex,63);assert.deepEqual(f.expectedAction,{type:'follow',actorId:'U2-17',from:{row:4,col:6},to:{row:4,col:7}});
 const stable=resolveToStability(f.beforeState,{artifactMode:'full'});assert.deepEqual(physics(stable),physics(f.beforeState),'Native qualification must not repair the transformed physical frame');assert.equal(validateAction(stable,f.expectedAction).ok,true);
 const core=transition(stable,f.expectedAction);assert.equal(core.outcome.status,'ongoing');
 const nativeProof=proveRelevantContinuation(core,'P2');assert.equal(nativeProof.kind,'proven-terminal','Fail here before admitting any presumed symmetry');assert.equal(nativeProof.complete,true);assert.equal(nativeProof.settlement.persistable,true);assert.deepEqual(nativeProof.candidateOutcome,{status:'p2_win',reason:'p1_commander_destroyed'});assert.deepEqual(physics(nativeProof.settlement.frame.occupancy),physics(f.expectedAfterState));
 let forwards=0;const result=await selectFastMove({state:stable,seed:7,simulations:128,temperature:.1,maxValueGap:.01,decisionCache:false},async()=>{forwards++;return {policyLogits:new Float32Array(2801),value:.375};});
 assert.equal(result.status,'ready');assert.deepEqual(result.nextState.outcome,{status:'p2_win',reason:'p1_commander_destroyed'});assert.equal(result.value,-1);assert.equal(result.valueSource,'exact-next-terminal-absolute-P1');assert.equal(forwards,1);assert.equal(result.simulations,0);assert.deepEqual(physics(result.nextState),physics(f.expectedAfterState));
});


test('optional singleton scan leaves stock a usable current-request allowance on the recorded Babs input',async t=>{
 const f=JSON.parse(readFileSync(new URL('./fixtures/optional-singleton-scan-starvation.json',import.meta.url)));
 let now=0,forwards=0,pending;t.mock.method(performance,'now',()=>now);
 // An external clock charges real native expansion work before inference. The
 // synchronous observer is removed before awaiting model output.
 withEngineComputationObserver(event=>{if(event.type==='expansion'&&forwards===0)now+=.05;},()=>{
  pending=selectFastMove({state:structuredClone(f.beforeState),seed:2026121665,simulations:8,temperature:1,maxValueGap:.1,maxNodes:2048,deadlineMs:500,decisionCache:false},async()=>{forwards++;const policyLogits=new Float32Array(2801);policyLogits[f.recordedKnownLegalIndices[0]]=10;return {policyLogits,value:.375};});
 });
 const result=await pending;assert.ok(forwards>0,'optional work must not consume the model fallback allowance');
 assert.equal(result.status,'ready');assert.equal(result.singletonFast.used,false);assert.ok(now<500);
 assert.equal(validateAction(f.beforeState,result.action).ok,true);assert.ok(result.nextState);
 assert.equal(result.value,.375,'absolute-P1 model value is retained by a masked fallback');
});

import {prepareRushCompletion,dispatchRushCompletion,rushCompletionSearchDeadline} from '../src/rush-completion.ts';
import {deterministicStateHash} from '../../game-engine/src/index.ts';
import {commander,makeState,unit} from '../../game-engine/test/helpers/state-builders.mjs';
const closeFixture=JSON.parse(readFileSync(new URL('./fixtures/closable-rush-response.json',import.meta.url)));
const completionRequest=()=>({state:structuredClone(closeFixture.beforeState),seed:2026123221,simulations:8,temperature:1,maxValueGap:.1,maxNodes:2048,decisionCache:false,deadlineMs:9993.171167,responseDeadlineMs:10043.171167});

test('expired optional cutoff returns the retained native legal Rush close with no model estimate or invented visits',async t=>{
 t.mock.method(performance,'now',()=>10000);let evaluations=0;
 const request=completionRequest(),before=structuredClone(request.state);
 assert.equal(deterministicStateHash(before),'48372da3cd52e6c71b4180ddb0747fd304827149b397e4c70ac7c656cb06cea3');
 assert.equal(deterministicStateHash(closeFixture.expectedAfterState),'d17e7401d81cab65a34e29ab46d89e710ed89af7da258965b9e402503a4e2501');
 const result=await selectFastMove(request,async()=>{evaluations++;throw Error('No model evaluation is permitted for legal completion');});
 assert.equal(result.status,'ready');assert.equal(result.reason,'native-legal-completion');assert.deepEqual(result.action,{type:'end_turn'});assert.equal(result.actionIndex,2800);
 assert.equal(evaluations,0);assert.equal(result.value,null);assert.equal(result.valueSource,'not-evaluated');assert.deepEqual(result.policy,[]);assert.deepEqual(result.actions,[]);assert.equal(result.nodes,0);assert.equal(result.simulations,0);
 assert.equal(result.legalCompletion.beforeHash,'48372da3cd52e6c71b4180ddb0747fd304827149b397e4c70ac7c656cb06cea3');assert.equal(result.legalCompletion.inventoryComplete,false);assert.equal(result.legality,undefined);
 assert.deepEqual(physics(result.nextState),physics(closeFixture.expectedAfterState));assert.equal(result.nextState.sideToMove,'P1');assert.equal(result.nextState.turnIndex,58);assert.equal(result.nextState.continuation,null);assert.deepEqual(result.nextState.outcome,{status:'ongoing'});assert.deepEqual(request.state,before);
});

test('illegal unsupplied Rush and mandatory Push never become an automatic End Turn',async t=>{
 t.mock.method(performance,'now',()=>10000);let evaluations=0;
 const unsupplied=makeState({pieces:[commander('C1','P1',3,6),commander('C2','P2',6,3),unit('A','P1',4,3),unit('B','P1',5,5),unit('E0','P2',0,4),unit('E1','P2',9,4),unit('E2','P2',4,2)],continuation:{type:'rush',owner:'P1',rushedPieceIds:['A'],rushChainPieceIds:['A'],chainLength:1}});
 assert.equal(validateAction(unsupplied,{type:'end_turn'}).ok,false);
 for(const state of [unsupplied,fixture.beforeState]){
  const result=await selectFastMove({...completionRequest(),state:structuredClone(state)},async()=>{evaluations++;throw Error('Expired search cannot evaluate');});
  assert.equal(result.status,'recovery');assert.equal(result.reason,'no-completed-search');assert.equal(result.legalCompletion,undefined);
 }
 assert.equal(evaluations,0);
});

test('hard global expiry and cancellation cannot dispatch a prepared legal close',async t=>{
 let now=10000;t.mock.method(performance,'now',()=>now);let evaluations=0;
 const request=completionRequest(),prepared=prepareRushCompletion(request);assert.ok(prepared);
 now=request.responseDeadlineMs;assert.throws(()=>dispatchRushCompletion(prepared,request),/computer_response_budget/);
 await assert.rejects(selectFastMove(request,async()=>{evaluations++;throw Error('No model');}),/computer_response_budget/);
 now=10000;const abort=new AbortController();request.signal=abort.signal;abort.abort();
 assert.throws(()=>dispatchRushCompletion(prepared,request),{name:'AbortError'});assert.equal(evaluations,0);
});

test('prepared closure rejects a changed native input fingerprint',t=>{
 t.mock.method(performance,'now',()=>10000);const request=completionRequest(),prepared=prepareRushCompletion(request);assert.ok(prepared);
 request.state.turnIndex++;assert.throws(()=>dispatchRushCompletion(prepared,request),/stale_completion_state/);
});

test('only a prepared current-state Rush edge reserves earlier optional search time',()=>{
 const request={...completionRequest(),deadlineMs:10500,responseDeadlineMs:10800};
 assert.equal(rushCompletionSearchDeadline(request,true),10300);
 assert.equal(rushCompletionSearchDeadline(request,false),10500,'required work keeps its original allowance');
 assert.equal(rushCompletionSearchDeadline({...request,deadlineMs:10100},true),10100,'a tighter caller cutoff remains binding');
 assert.equal(rushCompletionSearchDeadline({...request,responseDeadlineMs:10100},true),9600,'short remaining response selects the prepared close instead of starting optional work');
});
