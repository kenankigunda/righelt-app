import test from 'node:test';
import assert from 'node:assert/strict';
import {handleLiveGameRequest} from '../src/shell-live.ts';
import {asPreparedImportedHistory,createInitialGame,applyRevertToMove,applyServerAction} from '../src/shell-live-core.ts';
import {persistGameState} from '../src/shell-live-db.ts';
import {listLegalActions} from '../../game-engine/src/index.ts';
import {CURRENT_COMPUTER_MODEL,COMPUTER_MODEL_CHOICES,computerModelForCreation} from '../../shared-types/src/computer-play.ts';
import {prepareImportedHistory} from '../src/decision-archive.ts';
import {createFakeD1} from './support/fake-d1.mjs';
import {createFakeGameRooms} from './support/fake-game-rooms.mjs';
import {handleApiRequest} from './support/v2-test-adapter.mjs';
const seats={p1:'babs',p2:null};
function fixture(){
 const env={DB:createFakeD1()};env.GAME_ROOMS=createFakeGameRooms(()=>env);
 const call=async(route,body)=>{
  const response=await handleLiveGameRequest(new Request(`https://test/api/shell/${route}${body===undefined?'?identityId=owner':''}`,body===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identityId:'owner',protocolVersion:2,...body})}),env);
  return response.response?{status:response.response.status,body:await response.response.json()}:{status:response.status,body:response.body};
 };
 return {env,call};
}
for(const [label,targetModelId,expected]of [['cached client',undefined,'trained-20261029-1086'],['current client',CURRENT_COMPUTER_MODEL.id,CURRENT_COMPUTER_MODEL.id]])test(`${label} model update preserves its explicit target through the room and durable reload`,async()=>{
 const env={DB:createFakeD1()};env.GAME_ROOMS=createFakeGameRooms(()=>env);
 const call=async(path,body)=>{
  const response=await handleApiRequest(new Request(`https://test/api/shell/${path}`,body===undefined?undefined:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),env);
  return {status:response.status,body:await response.json()};
 };
 const created=await call('games',{identityId:'owner',computer:seats,computerModelId:'initial-1554'});
 assert.equal(created.status,200);const id=created.body.game.id;
 const control=(action,generation,extra={})=>call(`games/${id}/computer-control`,{identityId:'owner',deviceId:'device-a',action,generation,...extra});
 const acquired=await control('acquire',created.body.game.computer.generation);assert.equal(acquired.status,200);
 const generation=acquired.body.game.computer.generation;
 const rejected=await control('upgrade',generation,{targetModelId:'unknown-model'});assert.equal(rejected.status,409);assert.equal(rejected.body.error,'invalid_computer_model');
 const unchanged=await call(`games/${id}?identityId=owner`);assert.equal(unchanged.body.game.computer.modelId,'initial-1554');assert.equal(unchanged.body.game.computer.generation,generation);
 const updated=await control('upgrade',generation,targetModelId===undefined?{}:{targetModelId});assert.equal(updated.status,200);assert.equal(updated.body.game.computer.modelId,expected);
 env.GAME_ROOMS.restart(id);const restored=await call(`games/${id}?identityId=owner`);assert.equal(restored.body.game.computer.modelId,expected);
 assert.equal(restored.body.game.computer.generation,generation+1);
 const stale=await control('upgrade',generation,{targetModelId:CURRENT_COMPUTER_MODEL.id});assert.equal(stale.status,409);assert.equal(stale.body.error,'computer_control_changed');
});
for(const [name,requested,expected]of [['legacy omission',undefined,'initial-1554'],...COMPUTER_MODEL_CHOICES.map(choice=>[`explicit ${choice.label}`,choice.id,choice.id])]){
 test(`creation preserves ${name} prepared model across durable reload and conflicting recreation`,async()=>{
  const {env,call}=fixture();const created=await call('games',{gameId:'pinned',computer:seats,...(requested===undefined?{}:{computerModelId:requested})});
  assert.equal(created.status,200,JSON.stringify(created.body));assert.equal(created.body.game.computer.modelId,expected);
  env.GAME_ROOMS.restart('pinned');const loaded=await call('games/pinned');assert.equal(loaded.body.game.computer.modelId,expected);
  assert.equal((await call('games',{gameId:'pinned',computer:{p1:null,p2:'horus'},computerModelId:CURRENT_COMPUTER_MODEL.id})).status,409);
  const unchanged=(await call('games/pinned')).body.game.computer;assert.equal(unchanged.modelId,expected);assert.deepEqual(unchanged.seats,seats);
 });
 test(`history branch preserves ${name} prepared model without changing source`,async()=>{
  const {env,call}=fixture();const source=createInitialGame({gameId:'source',identityId:'owner',selfPlayMode:true});
  await persistGameState(env,source,1);
  const action=listLegalActions(source.board.state).find(a=>a.from&&a.to);assert.equal(applyServerAction(source,action).ok,true);await persistGameState(env,source,2);
  const before=JSON.stringify(source.board.state);const result=await call('history/branch',{gameId:'branch',sourceGameId:'source',sourceDecisionId:source.moves[0].moveId,computer:seats,...(requested===undefined?{}:{computerModelId:requested})});
  assert.equal(result.status,200,JSON.stringify(result.body));assert.equal(result.body.game.computer.modelId,expected);assert.deepEqual(result.body.game.board.state,source.moves[0].selectionSnapshot);
  env.GAME_ROOMS.restart('branch');assert.equal((await call('games/branch')).body.game.computer.modelId,expected);
  assert.equal(JSON.stringify((await call('games/source')).body.game.board.state),before);
 });
}
for(const value of ['',null,{},[],1554,'unknown-model','production-20261025-99','__proto__'])test(`explicit malformed or unpublished model fails closed: ${JSON.stringify(value)}`,async()=>{
 assert.equal(computerModelForCreation(value),null);const {call}=fixture();
 for(const route of ['games','history/branch']){
  const r=await call(route,{gameId:'rejected',sourceGameId:'missing',sourceDecisionId:'missing',computer:seats,computerModelId:value});assert.equal(r.status,400);assert.equal(r.body.error,'invalid_computer_model');
 }
});

test('history branch fails closed when an older source room cannot provide lineage v1',async()=>{
 const {env,call}=fixture();
 const source=createInitialGame({gameId:'source-skew',identityId:'owner',selfPlayMode:true});
 await persistGameState(env,source,1);
 const action=listLegalActions(source.board.state).find(candidate=>candidate.from&&candidate.to);
 assert.equal(applyServerAction(source,action).ok,true);
 await persistGameState(env,source,2);
 const rooms=env.GAME_ROOMS;
 env.GAME_ROOMS={
  idFromName:name=>rooms.idFromName(name),
  get(id){
   const stub=rooms.get(id);
   return {async fetch(request){
    const response=await stub.fetch(request);
    if(new URL(request.url).pathname!=='/prepare-branch'||!response.ok)return response;
    const body=await response.json();
    delete body.historyLineageVersion;
    delete body.importedHistory;
    return Response.json(body,{status:response.status});
   }};
  },
 };
 const result=await call('history/branch',{gameId:'skew-branch',sourceGameId:'source-skew',sourceDecisionId:source.moves[0].moveId});
 assert.equal(result.status,409,JSON.stringify(result.body));
 assert.deepEqual(result.body,{ok:false,error:'branch_history_upgrade_required'});
 assert.equal((await call('games/skew-branch')).status,404);
});

test('history branch preparation rejects ancestry larger than the destination writer bound without truncating it',async()=>{
 const {env}=fixture();
 const source=createInitialGame({gameId:'oversized-source',identityId:'owner',selfPlayMode:true});
 const action=listLegalActions(source.board.state).find(candidate=>candidate.from&&candidate.to);
 assert.equal(applyServerAction(source,action).ok,true);
 source.moves[0].notation='x'.repeat(2_100_000);
 const before=structuredClone(source.moves);
 await assert.rejects(
  prepareImportedHistory(env,source,null,'bounded-target'),
  /branch_history_too_large/,
 );
 assert.deepEqual(source.moves,before,'the rejected prefix remains immutable and untruncated');
});

test('prepared lineage rejects duplicate origins and dishonest source counts',async()=>{
 const {env}=fixture();
 const source=createInitialGame({gameId:'lineage-shape-source',identityId:'owner',selfPlayMode:true});
 const action=listLegalActions(source.board.state).find(candidate=>candidate.from&&candidate.to);
 assert.equal(applyServerAction(source,action).ok,true);
 const prepared=await prepareImportedHistory(env,source,null,'lineage-shape-target');
 assert.ok(asPreparedImportedHistory(prepared));
 assert.equal(asPreparedImportedHistory({...prepared,sources:prepared.sources.map(entry=>({...entry,moveCount:entry.moveCount+1}))}),null);
 assert.equal(asPreparedImportedHistory({...prepared,moves:[...prepared.moves,structuredClone(prepared.moves[0])],moveCount:prepared.moveCount+1}),null);
});

test('lineage completeness distinguishes unexplained number gaps from known undone decisions',async()=>{
 const {env}=fixture();
 const source=createInitialGame({gameId:'lineage-gap-source',identityId:'owner',selfPlayMode:true});
 for(let index=0;index<3;index+=1){
  const action=listLegalActions(source.board.state).find(candidate=>candidate.from&&candidate.to);
  assert.equal(applyServerAction(source,action).ok,true);
 }
 const [first,second,third]=source.moves;
 const unexplained={...source,moves:[first,third]};
 const unknownGap=await prepareImportedHistory(env,unexplained,null,'unknown-gap-target');
 assert.deepEqual(unknownGap.moves.map(move=>move.displayMoveNumber),[1,3]);
 assert.equal(unknownGap.complete,false);

 const knownUndone={...source,moves:[first,{...second,undone:true},third]};
 const accountedGap=await prepareImportedHistory(env,knownUndone,null,'known-gap-target');
 assert.deepEqual(accountedGap.moves.map(move=>move.displayMoveNumber),[1,3]);
 assert.equal(accountedGap.complete,true);
});

test('lineage completeness accepts a real Undo replacement and ignores its known undone tail',async()=>{
 const {env}=fixture();
 const source=createInitialGame({gameId:'lineage-undo-source',identityId:'owner',selfPlayMode:true});
 for(let index=0;index<3;index+=1){
  const action=listLegalActions(source.board.state).find(candidate=>candidate.from&&candidate.to);
  assert.equal(applyServerAction(source,action).ok,true);
 }
 assert.deepEqual(source.moves.map(move=>move.displayMoveNumber),[1,2,3]);
 assert.equal(applyRevertToMove(source,source.moves[1].moveId,'owner').ok,true);
 const replacement=listLegalActions(source.board.state).find(candidate=>candidate.from&&candidate.to);
 assert.equal(applyServerAction(source,replacement).ok,true);
 assert.deepEqual(source.moves.map(move=>[move.displayMoveNumber,move.undone===true]),[[1,false],[2,true],[3,true],[2,false]]);

 const prepared=await prepareImportedHistory(env,source,null,'lineage-undo-target');
 assert.deepEqual(prepared.moves.map(move=>move.displayMoveNumber),[1,2]);
 assert.equal(prepared.complete,true);
});

test('branching before an archived undone decision excludes its replacement and keeps ambiguous ancestry incomplete',async()=>{
 const {env}=fixture();
 const source=createInitialGame({gameId:'lineage-undone-cutoff',identityId:'owner',selfPlayMode:true});
 for(let index=0;index<3;index+=1){
  const action=listLegalActions(source.board.state).find(candidate=>candidate.from&&candidate.to);
  assert.equal(applyServerAction(source,action).ok,true);
 }
 const selected=source.moves[1];
 assert.equal(applyRevertToMove(source,selected.moveId,'owner').ok,true);
 const replacement=listLegalActions(source.board.state).find(candidate=>candidate.from&&candidate.to);
 assert.equal(applyServerAction(source,replacement).ok,true);

 const prepared=await prepareImportedHistory(env,source,selected,'lineage-undone-cutoff-target');
 assert.deepEqual(prepared.moves.map(move=>[move.displayMoveNumber,move.importedFrom?.decisionId]),[[1,source.moves[0].moveId]]);
 assert.equal(prepared.complete,true);

 const duplicatePrior={...source.moves[0],moveId:'ambiguous-prior'};
 const ambiguous=await prepareImportedHistory(env,{...source,moves:[source.moves[0],duplicatePrior,...source.moves.slice(1)]},selected,'lineage-ambiguous-cutoff-target');
 assert.deepEqual(ambiguous.moves.map(move=>move.displayMoveNumber),[1,1]);
 assert.equal(ambiguous.complete,false);
});
