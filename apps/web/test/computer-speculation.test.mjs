import test from 'node:test';
import assert from 'node:assert/strict';
import {createComputerSpeculation} from '../shell/computer-speculation.js';
const state={pieces:[],sideToMove:'P1',turnIndex:0,outcome:{status:'ongoing'}};
const input={scope:'owner',gameId:'g',revision:2,generation:3,modelId:'model',state,request:{state}};
const game=()=>({id:'g',gameplayRevision:2,computer:{generation:3,modelId:'model'},board:{state:structuredClone(state)}});
test('candidate can be consumed only by exact acknowledged authority',async()=>{
 let computes=0;const speculation=createComputerSpeculation({compute:async()=>{computes++;return {result:{status:'ready'}};}});const candidate=speculation.start(input);
 assert.equal(speculation.take({...game(),gameplayRevision:1},'owner'),null);assert.equal(speculation.take(game(),'other'),null);
 assert.equal(speculation.take(game(),'owner'),candidate);await candidate.promise;assert.equal(computes,1);assert.equal(speculation.snapshot(),null);
});
test('discard before queued compute prevents obsolete worker startup',async()=>{
 let computes=0;const speculation=createComputerSpeculation({compute:async()=>{computes++;}}),candidate=speculation.start(input);speculation.discard();await candidate.promise;assert.equal(computes,0);
});

test('prepared work that finishes late cannot be consumed as a fresh result',async()=>{let now=0;const s=createComputerSpeculation({clock:()=>now,compute:async()=>({result:{status:'ready'}})});const candidate=s.start({...input,responseDeadline:15000});await candidate.promise;now=15000;assert.equal(s.matches(game(),'owner'),false);assert.equal(s.take(game(),'owner'),null);s.discard();});

test('queued speculative compute spends elapsed host time instead of restarting its duration',async()=>{let now=1000,request;const s=createComputerSpeculation({clock:()=>now,responseNow:()=>now,compute:async r=>{request=r;return {result:{status:'ready'}};}});const candidate=s.start({...input,responseDeadline:16000,request:{...input.request,responseBudget:{remainingMilliseconds:15000,localIndex:2}}});now=5000;await candidate.promise;assert.deepEqual(request.responseBudget,{remainingMilliseconds:11000,localIndex:2});});
