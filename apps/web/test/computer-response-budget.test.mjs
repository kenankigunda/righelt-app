import test from 'node:test';import assert from 'node:assert/strict';
import {ComputerRuntime} from '../shell/computer-runtime.js';
import {CURRENT_COMPUTER_MODEL,DEFENSIVE_2026_COMPUTER_MODEL,DECEMBER_17_2026_COMPUTER_MODEL,DECEMBER_16_2026_COMPUTER_MODEL,DECEMBER_13_2026_COMPUTER_MODEL,CANDIDATE_C_COMPUTER_MODEL} from '../generated/packages/shared-types/src/computer-play.js';
const state={boardSize:10,pieces:[],sideToMove:'P1',turnIndex:0,continuation:null,outcome:{status:'ongoing'}};
function fixture(modelId=CURRENT_COMPUTER_MODEL.id){let now=900000;const timers=new Map();let serial=0;const worker={messages:[],postMessage(m){this.messages.push(m);},terminate(){this.terminated=true;}};const runtime=new ComputerRuntime({now:()=>now,timers:{setTimeout(fn,ms){timers.set(++serial,{fn,ms});return serial;},clearTimeout(id){timers.delete(id);}}});runtime.worker=worker;runtime.modelId=modelId;runtime.supportedSearchPolicies=['fast500-v1'];return {runtime,worker,timers,setTime:t=>now=t,request:{gameId:'g',gameplayRevision:1,state,modelId,profile:'horus',seed:7,controlGeneration:1},send(result={status:'ready'}){const m=worker.messages.at(-1);runtime.receive(worker,{...m,type:'computed',result});}};}
test('FAST500 models carry finite remaining duration while stock keeps its public budget',async()=>{for(const [model,fast]of [[CURRENT_COMPUTER_MODEL,true],[DECEMBER_17_2026_COMPUTER_MODEL,true],[DECEMBER_16_2026_COMPUTER_MODEL,true],[DECEMBER_13_2026_COMPUTER_MODEL,true],[CANDIDATE_C_COMPUTER_MODEL,false]]){const f=fixture(model.id),op=f.runtime.compute({...f.request,responseBudget:{remainingMilliseconds:4000,localIndex:3}});await Promise.resolve();await Promise.resolve();const m=f.worker.messages.at(-1);assert.equal(m.profile.simulations,128);if(fast){assert.equal(m.searchPolicy,'fast500-v1');assert.deepEqual(m.responseBudget,{remainingMilliseconds:4000,localIndex:3});assert.equal(m.deadlineMs,undefined);}else{assert.equal(m.searchPolicy,undefined);assert.equal(m.responseBudget,undefined);}f.send();await op;assert.equal(f.timers.size,0);}});
test('progress cannot renew shared response deadline; host rejects a late ready packet',async()=>{const f=fixture(),op=f.runtime.compute({...f.request,responseBudget:{remainingMilliseconds:4000,localIndex:1}}),rejected=assert.rejects(op,/computer_response_budget/);await Promise.resolve();await Promise.resolve();const m=f.worker.messages.at(-1);f.setTime(902000);f.runtime.receive(f.worker,{...m,type:'progress',work:100});assert.ok([...f.timers.values()].some(t=>t.ms===4000));f.setTime(904000);f.send();await rejected;assert.equal(f.worker.terminated,true);assert.equal(f.runtime.pending,null);});
test('cold in-turn preparation spends budget before request; expired preparation never posts work',async()=>{for(const elapsed of [2000,4000]){const f=fixture();let release;f.runtime.prepare=()=>new Promise(r=>release=r);const op=f.runtime.compute({...f.request,responseBudget:{remainingMilliseconds:4000,localIndex:0}});const rejected=elapsed===4000?assert.rejects(op,/computer_response_budget/):null;f.setTime(900000+elapsed);release();await Promise.resolve();await Promise.resolve();if(elapsed===4000){await rejected;assert.equal(f.worker.messages.length,0);}else{assert.equal(f.worker.messages[0].responseBudget.remainingMilliseconds,2000);f.send();await op;}}});

test('FAST500 preparation requires worker policy support; stock initialization remains supported',async()=>{
 const {readFile}=await import('node:fs/promises');const {sha256}=await import('../shell/verified-assets.js');
 const payload=new Uint8Array([1,2,3]),hash=await sha256(payload);
 const modelAssets=new Map([
  ['/computer/models/trained-20261217-0128.onnx',await readFile(new URL('../computer/models/trained-20261217-0128.onnx',import.meta.url))],
  ['/computer/models/trained-20261217-2626.onnx',await readFile(new URL('../computer/models/trained-20261217-2626.onnx',import.meta.url))],
  ['/computer/models/trained-20261216-0064.onnx',await readFile(new URL('../computer/models/trained-20261216-0064.onnx',import.meta.url))],
  ['/computer/models/trained-20261213-0064.onnx',await readFile(new URL('../computer/models/trained-20261213-0064.onnx',import.meta.url))],
  ['/computer/models/candidate-c-20261124-2626.onnx',await readFile(new URL('../computer/models/candidate-c-20261124-2626.onnx',import.meta.url))],
 ]);
 for(const [model,capabilities,accepted]of [[CURRENT_COMPUTER_MODEL,undefined,false],[CURRENT_COMPUTER_MODEL,['fast500-v1'],true],[DECEMBER_17_2026_COMPUTER_MODEL,['fast500-v1'],true],[DECEMBER_16_2026_COMPUTER_MODEL,undefined,false],[DECEMBER_16_2026_COMPUTER_MODEL,['fast500-v1'],true],[DECEMBER_13_2026_COMPUTER_MODEL,undefined,false],[DECEMBER_13_2026_COMPUTER_MODEL,['fast500-v1'],true],[CANDIDATE_C_COMPUTER_MODEL,undefined,true]]){
  const manifest={schema:1,runtimeVersion:'fixture-ABI-compatible',assets:Object.fromEntries(['worker','runtimeMjs','runtimeWasm'].map(name=>[name,{url:'/computer/runtime/'+name+'.bin',bytes:payload.length,sha256:hash}]))};
  let worker;
  const runtime=new ComputerRuntime({workerFactory:()=>worker={postMessage(message){queueMicrotask(()=>this.onmessage({data:{...message,type:'initialized',modelVersion:message.modelVersion,backend:'wasm',threads:1,...(capabilities?{supportedSearchPolicies:capabilities}:{})}}));},terminate(){this.terminated=true;}},fetchImpl:async url=>{const pathname=new URL(String(url),'https://fixture.invalid').pathname;if(pathname.endsWith('/manifest.json'))return Response.json(manifest);if(pathname.endsWith('.onnx')){const bytes=modelAssets.get(pathname);assert.ok(bytes,`Missing descriptor URL fixture: ${pathname}`);return new Response(bytes);}return new Response(payload);}});
  try{if(accepted){await runtime.prepare(model.id);assert.equal(runtime.modelId,model.id);}else{await assert.rejects(runtime.prepare(model.id),/runtime-incompatible/);assert.equal(runtime.modelId,null);assert.equal(worker.terminated,true);}}finally{runtime.cancel('fixture-complete');}
 }
});

test('actual host requests head Tau128 but retained C17 Tau32 under the same finite FAST clock',async()=>{
 for(const[model,expected]of [[CURRENT_COMPUTER_MODEL,128],[DECEMBER_17_2026_COMPUTER_MODEL,32]]){
  const f=fixture(model.id),op=f.runtime.compute({...f.request,profile:'tau',responseBudget:{remainingMilliseconds:4000,localIndex:0}});await Promise.resolve();await Promise.resolve();
  const m=f.worker.messages.at(-1);assert.equal(m.analysis,false);assert.equal(m.profileKey,'tau');assert.deepEqual([m.profile.simulations,m.profile.temperature,m.profile.maxValueGap,m.profile.version],[expected,.5,.05,'experimental-v1']);assert.equal(m.searchPolicy,'fast500-v1');assert.deepEqual(m.responseBudget,{remainingMilliseconds:4000,localIndex:0});f.send();await op;
 }
});

test('head analysis explicitly keeps stock Horus128 with deterministic selection',async()=>{
 const f=fixture(),op=f.runtime.compute({...f.request,profile:'tau',analysis:true});await Promise.resolve();await Promise.resolve();const m=f.worker.messages.at(-1);
 assert.equal(m.analysis,true);assert.equal(m.profileKey,'horus');assert.deepEqual([m.profile.simulations,m.profile.temperature,m.profile.maxValueGap],[128,0,0]);assert.equal(m.searchPolicy,undefined);assert.equal(m.responseBudget,undefined);f.send();await op;
});

test('defensive host admits one30second allowance, preserves Tau128, and rejects late packets',async()=>{
 const f=fixture(DEFENSIVE_2026_COMPUTER_MODEL.id);f.runtime.supportedSearchPolicies.push('defense30-v1');
 const op=f.runtime.compute({...f.request,profile:'tau',responseBudget:{remainingMilliseconds:30000,localIndex:2,extended:true}});
 const rejected=assert.rejects(op,/computer_response_budget/);await Promise.resolve();await Promise.resolve();
 const m=f.worker.messages.at(-1);assert.equal(m.searchPolicy,'defense30-v1');assert.equal(m.profile.simulations,128);
 assert.deepEqual(m.responseBudget,{remainingMilliseconds:30000,localIndex:2,extended:true});
 f.setTime(929999);f.runtime.receive(f.worker,{...m,type:'progress',work:100});
 assert.ok([...f.timers.values()].some(t=>t.ms===30000));f.setTime(930000);f.send();await rejected;
 assert.equal(f.worker.terminated,true);assert.equal(f.runtime.pending,null);
});
test('neither an unextended defensive request nor a retained model can inflate its response allowance',async()=>{
 for(const [model,remaining,extended]of [[DEFENSIVE_2026_COMPUTER_MODEL,15001,false],[DEFENSIVE_2026_COMPUTER_MODEL,30001,true],[CURRENT_COMPUTER_MODEL,20000,true]]){
  const f=fixture(model.id);await assert.rejects(f.runtime.compute({...f.request,responseBudget:{remainingMilliseconds:remaining,localIndex:1,extended}}),/computer_response_budget/);
  assert.equal(f.worker.messages.length,0);
 }
});

test('retained defensive steps are fenced by position, game, model, profile, control and cancellation',async()=>{
 const {deterministicStateHash}=await import('../generated/packages/game-engine/src/hash.js');
 const before={...state,turnIndex:15},after={...state,turnIndex:16};
 for(const change of ['none','position','game','control','profile','cancel']){
  const f=fixture(DEFENSIVE_2026_COMPUTER_MODEL.id);f.runtime.supportedSearchPolicies.push('defense30-v1');
  const request={...f.request,state:before,responseBudget:{remainingMilliseconds:2000,localIndex:0}};
  const first=f.runtime.compute(request);await Promise.resolve();await Promise.resolve();
  f.send({status:'ready',action:{type:'pass'},defensivePlan:{scope:{version:'full-response-v1',defender:'P1',turnBoundary:17},originHash:deterministicStateHash(before),steps:[{beforeHash:deterministicStateHash(before),action:{type:'pass'}},{beforeHash:deterministicStateHash(after),action:{type:'end_turn'}}]}});await first;
  const next={...request,state:change==='position'?before:after,gameId:change==='game'?'other':request.gameId,profile:change==='profile'?'babs':request.profile,controlGeneration:change==='control'?2:1,responseBudget:{remainingMilliseconds:400,localIndex:1}};
  if(change==='cancel'){f.runtime.cancel('page-hidden');assert.equal(f.runtime.defensePlan,null);continue;}
  const pending=f.runtime.compute(next);await Promise.resolve();await Promise.resolve();const message=f.worker.messages.at(-1);
  assert.equal(Boolean(message.defensiveContinuation),change==='none');
  if(change==='none')assert.deepEqual(message.defensiveContinuation,{originHash:deterministicStateHash(before),beforeHash:deterministicStateHash(after),action:{type:'end_turn'}});
  f.send({status:'ready',action:{type:'end_turn'}});await pending;assert.equal(f.runtime.defensePlan,null);
 }
});
