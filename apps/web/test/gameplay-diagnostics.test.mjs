import test from 'node:test';
import assert from 'node:assert/strict';
import {createGameplayDiagnostics, sanitizeGameplayEvent} from '../shell/gameplay-diagnostics.js';

test('gameplay diagnostics are bounded, normalized, redacted and severity-routed', () => {
  const calls = {warn:[],error:[],info:[]}, logger = Object.fromEntries(Object.keys(calls).map(key => [key, value => calls[key].push(JSON.parse(value))]));
  let now = 100;
  const stream = createGameplayDiagnostics({logger,limit:2,clock:()=>now++,policy:()=>({phase:'guest_only',guestPlayEnabled:true,accountPlayEnabled:false,accountServicesAvailable:false,maintenance:false})});
  stream.record({type:'action_admission',gameId:'game',identityId:'SECRET',action:{type:'move',from:{row:1,col:2},to:{row:2,col:2},secret:'SECRET'},legal:true,admission:'blocked',reason:'journal_timeout',noRequestSent:true});
  stream.record({type:'request_failed',gameId:'game',requestId:crypto.randomUUID(),status:503,result:'failed',code:'temporarily_unavailable'});
  stream.record({type:'command_settled',gameId:'game',commandId:'v2:kept',result:'accepted',gameplayRevision:2});
  assert.equal(stream.snapshot().length,2);
  assert.equal(stream.snapshot()[0].blockReason,'account_service_unavailable');
  assert.deepEqual(stream.snapshot()[0].policy,{phase:'guest_only',guestPlayEnabled:true,accountPlayEnabled:false,accountServicesAvailable:false,maintenance:false});
  assert.equal(stream.snapshot()[1].result,'accepted');
  assert.equal(JSON.stringify([...calls.warn,...calls.error,...calls.info]).includes('SECRET'),false);
  assert.equal(calls.warn.length,2);
  assert.equal(calls.info.length,0);
  assert.equal(stream.status('game'),'The latest gameplay action is confirmed.');
});

test('diagnostic sanitizer rejects arbitrary nested values and unknown causes',()=>{
  const event=sanitizeGameplayEvent({type:'blocked',reason:'database exploded with secret',action:{type:'move',payload:{token:'SECRET'}},policy:{phase:'coexistence',guestPlayEnabled:true,token:'SECRET'}});
  assert.equal(event.blockReason,'unavailable');
  assert.deepEqual(event.action,{type:'move'});
  assert.deepEqual(event.policy,{phase:'coexistence',guestPlayEnabled:true});
  assert.equal(JSON.stringify(event).includes('SECRET'),false);
});
