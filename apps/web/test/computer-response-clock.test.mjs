import test from 'node:test';import assert from 'node:assert/strict';
import {createComputerResponseClock} from '../shell/computer-response-clock.js';
import {DEFENSIVE_2026_COMPUTER_MODEL,CURRENT_COMPUTER_MODEL} from '../generated/packages/shared-types/src/computer-play.js';
const state=(sideToMove='P1')=>({sideToMove,outcome:{status:'ongoing'}});
function fixture(){let now=1000;const context={visible:true,authenticated:true,transport:{},accountGeneration:1,game:{id:'g',computer:{generation:1,modelId:'new'},board:{state:state()}}};return {context,setTime:t=>now=t,clock:createComputerResponseClock({clock:()=>now})};}
test('accepted same-controller Rush and speculative continuation share15seconds, not per-action clocks',()=>{const f=fixture(),a=f.clock.forState(f.context,state());assert.equal(a.deadline,16000);f.setTime(9000);f.clock.accepted(f.context,state(),state());const b=f.clock.forState(f.context,state());assert.equal(b.localIndex,1);assert.equal(b.remainingMilliseconds,7000);f.setTime(16000);assert.equal(f.clock.forState(f.context,state()).remainingMilliseconds,0);assert.equal(f.clock.live(a.deadline),false);});
test('actual Retreat controller interruptions start new responses without treating turn owner as controller',()=>{const f=fixture();f.clock.forState(f.context,state());f.setTime(4000);f.clock.accepted(f.context,state(),state('P2'));assert.equal(f.clock.forState(f.context,state('P2')).deadline,19000);f.setTime(5000);f.clock.accepted(f.context,state('P2'),state());assert.equal(f.clock.forState(f.context,state()).localIndex,0);assert.equal(f.clock.forState(f.context,state()).deadline,20000);});
test('metadata renewal/revision/receipt retry does not replenish response; account/game/model/generation fences do',()=>{for(const field of ['account','game','model','generation','transport']){const f=fixture();f.clock.forState(f.context,state());f.setTime(5000);f.context.game.gameplayRevision=5;f.clock.observe(f.context);assert.equal(f.clock.forState(f.context,state()).deadline,16000);if(field==='account')f.context.accountGeneration++;if(field==='game')f.context.game.id='other';if(field==='model')f.context.game.computer.modelId='other';if(field==='generation')f.context.game.computer.generation++;if(field==='transport')f.context.transport={};f.clock.observe(f.context);assert.equal(f.clock.forState(f.context,state()).deadline,20000);}});
test('hide retires old scope; speculative new-controller clock is not reset by unconfirmed predecessor board',()=>{const f=fixture();f.clock.forState(f.context,state());f.clock.accepted(f.context,state(),state('P2'));f.setTime(4000);f.clock.forState(f.context,state('P2'));f.setTime(6000);f.clock.observe(f.context,{controllerAuthoritative:false});assert.equal(f.clock.forState(f.context,state('P2')).deadline,19000);f.context.visible=false;f.clock.observe(f.context);f.context.visible=true;assert.equal(f.clock.forState(f.context,state('P2')).deadline,21000);});

test('missing optimistic endpoint cannot buy a new15second clock after admission',()=>{const f=fixture();f.clock.forState(f.context,state());f.setTime(9000);f.clock.accepted(f.context,state(),undefined);assert.equal(f.clock.forState(f.context,state()).deadline,16000);assert.equal(f.clock.forState(f.context,state()).localIndex,1);});

const calm=()=>({...state(),pieces:[{id:'C1',owner:'P1',kind:'commander',supplied:true,position:{row:0,col:9}},{id:'C2',owner:'P2',kind:'commander',supplied:true,position:{row:9,col:0}}]});
const threatened=()=>({...calm(),pieces:[...calm().pieces,{id:'E',owner:'P2',kind:'unit',supplied:true,position:{row:2,col:8}}]});
test('defensive threat extends the original response once, without buying another clock per Rush',()=>{
 const f=fixture();f.context.game.computer.modelId=DEFENSIVE_2026_COMPUTER_MODEL.id;
 assert.equal(f.clock.forState(f.context,calm()).deadline,16000);
 f.setTime(9000);const extended=f.clock.forState(f.context,threatened());
 assert.equal(extended.deadline,31000);assert.equal(extended.remainingMilliseconds,22000);assert.equal(extended.extended,true);
 f.clock.accepted(f.context,threatened(),threatened());f.setTime(20000);
 assert.equal(f.clock.forState(f.context,threatened()).deadline,31000);
 assert.equal(f.clock.forState(f.context,threatened()).remainingMilliseconds,11000);
 f.setTime(31000);assert.equal(f.clock.forState(f.context,threatened()).remainingMilliseconds,0);
});
test('a threat cannot resurrect an expired response or change a retained policy deadline',()=>{
 const f=fixture();f.context.game.computer.modelId=DEFENSIVE_2026_COMPUTER_MODEL.id;f.clock.forState(f.context,calm());f.setTime(16000);
 assert.deepEqual([f.clock.forState(f.context,threatened()).deadline,f.clock.forState(f.context,threatened()).extended],[16000,false]);
 const old=fixture();old.context.game.computer.modelId=CURRENT_COMPUTER_MODEL.id;
 assert.equal(old.clock.forState(old.context,threatened()).deadline,16000);
});
