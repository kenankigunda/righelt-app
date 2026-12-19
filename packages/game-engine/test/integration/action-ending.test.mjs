import test from 'node:test';import assert from 'node:assert/strict';
import {evaluateActionEnding,endingContextForTransition} from '../../src/action-ending.ts';
import {automaticEndingCorpus} from '../helpers/automatic-ending-corpus.mjs';
const entry=name=>automaticEndingCorpus().find(e=>e.name===name);
test('incoming sole-Pass loss requires actual settled turn context, not just a matching board',()=>{
 const state=entry('incoming sole-Pass loss').state,before=structuredClone(state);
 assert.equal(evaluateActionEnding(state,{turnOwnerSide:'P1',turnSettled:false}).cause,null);
 const end=evaluateActionEnding(state,{turnOwnerSide:'P1',turnSettled:true});
 assert.deepEqual(end.cause,{kind:'incoming-turn-immobility',incomingSide:'P2'});assert.deepEqual(end.state.outcome,{status:'p1_win',reason:'p2_incoming_turn_immobility'});assert.deepEqual(state,before);
});
test('Retreat interruption retains pre-action attacker as owner and never manufactures accepted Push linkage',()=>{
 const before=entry('saving defender retreat').state;assert.equal(before.sideToMove,'P2');assert.equal(before.continuation.attackerOwner,'P1');
 const after=structuredClone(before);after.sideToMove='P1';after.continuation.owner='P1';after.continuation.phase='follow';
 assert.deepEqual(endingContextForTransition(before,after),{turnOwnerSide:'P1',turnSettled:false});assert.equal(endingContextForTransition(before,after).push,undefined);
 const incoming={...after,turnIndex:before.turnIndex+1,sideToMove:'P2',continuation:null};assert.deepEqual(endingContextForTransition(before,incoming),{turnOwnerSide:'P1',turnSettled:true});
});
test('missing acknowledged Push linkage remains unknown even when physical settlement looks terminal',()=>{
 const f=entry('trapped defender finality'),before=structuredClone(f.state);
 const unknown=evaluateActionEnding(f.state,{turnOwnerSide:'P1',turnSettled:false});assert.equal(unknown.cause,null);assert.equal(unknown.evidence.kind,'unknown');assert.equal(unknown.state.outcome.status,'ongoing');assert.deepEqual(f.state,before);
 const linked=evaluateActionEnding(f.state,{turnOwnerSide:'P1',turnSettled:false,push:f.options.push});assert.equal(linked.state.outcome.status,'p1_win');assert.equal(linked.cause.kind,'relevant-continuation-finality');assert.equal(linked.state.terminalDisplacement.decisionId,'benchmark-push');
});
test('interrupted finality proof preserves ongoing state and cannot turn physical settlement into terminal truth',()=>{
 const state=entry('required terminal continuation').state,before=structuredClone(state),unknown=evaluateActionEnding(state,{turnOwnerSide:'P1',turnSettled:false,maxExpansions:1});
 assert.equal(unknown.cause,null);assert.equal(unknown.evidence.kind,'unknown');assert.equal(unknown.state.outcome.status,'ongoing');assert.deepEqual(state,before);
});
