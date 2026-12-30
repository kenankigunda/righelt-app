import test from 'node:test';import assert from 'node:assert/strict';
import {computerSearchDeadline,DEFENSIVE_COMPUTER_RESPONSE_POLICY} from '../../shared-types/src/computer-response.ts';
test('first request and nonRush keep full remaining duration on any worker clock origin',()=>{for(const now of [0,100,9000000]){assert.deepEqual(computerSearchDeadline({remainingMilliseconds:15000,localIndex:0,rush:true,now}),{responseDeadline:now+15000,searchDeadline:now+15000});assert.equal(computerSearchDeadline({remainingMilliseconds:7000,localIndex:9,rush:false,now}).searchDeadline,now+7000);}});
test('laterRush caps SEARCH at500 with50ms finalization runway; global clock stays unchanged',()=>{assert.deepEqual(computerSearchDeadline({remainingMilliseconds:7000,localIndex:1,rush:true,now:10000}),{responseDeadline:17000,searchDeadline:10500});assert.deepEqual(computerSearchDeadline({remainingMilliseconds:200,localIndex:3,rush:true,now:10000}),{responseDeadline:10200,searchDeadline:10150});});
test('exhausted, inflated and malformed duration cannot become a fresh response',()=>{for(const remainingMilliseconds of [0,-1,NaN,15001,Infinity])assert.throws(()=>computerSearchDeadline({remainingMilliseconds,localIndex:1,rush:true,now:0}),/computer_response_budget/);assert.throws(()=>computerSearchDeadline({remainingMilliseconds:100,localIndex:-1,rush:true,now:0}),/computer_response_budget/);});

test('defensive continuations use remaining time and only a declared extension permits30seconds',()=>{
 const base={policy:DEFENSIVE_COMPUTER_RESPONSE_POLICY,remainingMilliseconds:7000,localIndex:3,rush:true,now:10000};
 assert.deepEqual(computerSearchDeadline(base),{responseDeadline:17000,searchDeadline:17000});
 assert.deepEqual(computerSearchDeadline({...base,remainingMilliseconds:30000,extended:true}),{responseDeadline:40000,searchDeadline:40000});
 for(const input of [{...base,remainingMilliseconds:15001},{...base,remainingMilliseconds:30001,extended:true},{...base,extended:'yes'},{...base,policy:'unknown'}])assert.throws(()=>computerSearchDeadline(input),/computer_response_budget/);
 assert.throws(()=>computerSearchDeadline({...base,policy:'fast500-v1',remainingMilliseconds:30000,extended:true}),/computer_response_budget/);
});


import {scanPhysicalSingleton} from '../src/fast-select.ts';
const action={type:'pass'};
function scanFixture(items,deadline=500,origin=0){
 let now=origin,calls=0;const scan=(_state,classify,accept)=>{for(let i=0;i<items.length;i++){const item=items[i];const legal=classify(()=>{calls++;now+=item.cost??0;if(item.error)throw Error(item.error);return item.legal;});accept(i,action,legal);}};
 const result=scanPhysicalSingleton({}, {scan,run:(operation,check)=>{check();const result=operation();check();return result;},live:()=>{},now:()=>now,deadlineMs:origin+deadline});return{...result,calls,elapsed:now-origin};
}
test('optional singleton work stops after two proved legal actions without touching another rule',()=>{
 const r=scanFixture([{legal:true},{legal:true},{error:'must-not-run'}]);assert.equal(r.calls,2);assert.equal(r.actions.length,2);assert.equal(r.evidence.complete,false);assert.equal(r.evidence.unknown,0);assert.equal(r.evidence.reason,'multiple-native-legal-actions');
});
test('one known legal action qualifies only when all remaining rules complete',()=>{
 const r=scanFixture([{legal:false},{legal:true},{legal:false}]);assert.equal(r.evidence.complete,true);assert.equal(r.evidence.unknown,0);assert.equal(r.actions.length,1);
 const unknown=scanFixture([{legal:true},{legal:undefined}]);assert.equal(unknown.evidence.complete,false);assert.equal(unknown.evidence.unknown,1);
});
test('optional scan yields within the current request and never converts partial inventory into singleton',()=>{
 for(const origin of[0,9000000]){const r=scanFixture([{legal:true,cost:60},{legal:false,cost:60},{error:'no-stock-runway'}],500,origin);assert.equal(r.calls,2);assert.equal(r.actions.length,1);assert.equal(r.evidence.complete,false);assert.equal(r.evidence.reason,'singleton-scan-budget');assert.ok(r.elapsed<500);}
});

import {computerResponseAbortDelay} from '../../shared-types/src/computer-response.ts';
test('worker cancellation follows the hard response deadline after optional Rush search has expired',()=>{
 const limits=computerSearchDeadline({remainingMilliseconds:43.171167,localIndex:3,rush:true,now:10000});
 assert.ok(limits.searchDeadline<10000);assert.equal(limits.responseDeadline,10043.171167);
 assert.ok(Math.abs(computerResponseAbortDelay(limits.responseDeadline,10000)-43.171167)<1e-9);
 assert.equal(computerResponseAbortDelay(limits.responseDeadline,10044),1);
 for(const value of [NaN,Infinity])assert.throws(()=>computerResponseAbortDelay(value,10000),/computer_response_budget/);
});
