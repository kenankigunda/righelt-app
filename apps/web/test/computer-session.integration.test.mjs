import {createOperationManager} from '../shell/operation-manager.js';
import {readProjectedGame} from '../../../e2e/support/computer-projection.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createComputerSession } from '../shell/computer-session.js';
import { renderComputerProgress } from '../shell/computer-view.js';
import { COMPUTER_CAPABILITIES, COMPUTER_TIMING, CURRENT_COMPUTER_MODEL, OCTOBER_2026_COMPUTER_MODEL, createComputerControl, changeComputerControl } from '../generated/packages/shared-types/src/computer-play.js';
import { createInitialState } from '../generated/packages/game-engine/src/state.js';

// Use the production command-handle implementation, not a fabricated flat state.
function admittedHandle(result, committed=Promise.resolve()){
 const manager=createOperationManager(),id=crypto.randomUUID();
 const handle=manager.enqueue({id,gameId:'g',result});
 void committed.then(()=>manager.confirm(id),error=>manager.fail(id,error));
 return handle;
}

function fixture({analysisRuntime, canAnalyze = true, modelId = CURRENT_COMPUTER_MODEL.id, monotonicNow = null, timers = {setInterval(){return 1;},clearInterval(){}}, onChange = () => {}} = {}) {
  let contextReads = 0;
  let now = 100, visible = true, authenticated = true, unresolved = false, generation = 1, submitted = 0, computed = 0, blocked = false, pending;
  const cancelEvents=[];
  let progress;
  let game = { id: 'g', gameplayRevision: 0, computer: createComputerControl('owner', { p1: 'babs', p2: null }, modelId), board: { state: createInitialState() } };
  const saved = [], controls = [], computeRequests = []; let authContextId = 'session';
  let transport = { getIdentityId: () => 'owner', getGameViewModel: () => ({ ...game, pendingCommandCount: 0, sharedMutationsBlocked: blocked }), loadGame: async () => game,
    computerControl: async (_, values) => { controls.push({...values,authContextId}); game = { ...game, computer: changeComputerControl(game.computer, { ...values, ownerId: 'owner', authContextId, now, turnIndex: 0 }) }; },
    decisionAttempt: async (_, value) => { saved.push(value); },
    applyGameAction: async () => { submitted++; return { committed: Promise.resolve() }; },
  };
  const runtime = { compute: async (request, onProgress) => new Promise((resolve, reject) => { computeRequests.push(structuredClone(request)); computed++; progress = onProgress; pending = { resolve, reject }; }), cancel: (reason,options) => { cancelEvents.push({reason,options}); pending?.reject(Error('cancelled')); pending = null; } };
  const session = createComputerSession({ deviceId: 'device', runtime, analysisRuntime: analysisRuntime ?? runtime, clock: () => now, responseNow: monotonicNow ?? (() => now), timers, onChange, getContext: () => { contextReads++; return { game: unresolved ? null : game, transport, accountGeneration: generation, authenticated, canAnalyze, visible }; } });
  return { session, controls, contextReads:()=>contextReads, cancelEvents, relogin: () => {generation++;authContextId=`session-${generation}`;transport={...transport};}, get transport() {return transport;}, changeAccount: () => {generation++;}, changeTransport: () => {transport = {...transport};}, logout: () => { authenticated = false; generation++; session.suspend(); }, switchGame: () => { unresolved=false; game = { ...game, id: 'other-game' }; }, advanceRevision:()=>{game={...game,gameplayRevision:game.gameplayRevision+1};}, unresolvedGame: () => { unresolved=true; }, game: () => game, saved, setBlocked: value => { blocked = value; }, computations: () => computed, computeRequests:()=>computeRequests, setTime: value => { now = value; }, hide: () => { visible = false; }, show: () => {visible = true;}, pending: () => pending, progress: value => progress?.(value), submissions: () => submitted, cancellations: () => cancelEvents.length };
}

test('successful acquisition wakes once without an interval tick and concurrent gate observers cannot duplicate work',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());
 await Promise.all([f.session.tick(),f.session.tick(),f.session.tick()]);
 await Promise.resolve();await Promise.resolve();await Promise.resolve();
 assert.equal(f.computations(),1);assert.equal(f.controls.filter(value=>value.action==='acquire').length,1);
 f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.submissions(),1);assert.equal(f.saved.length,1);
});

test('successful renewal wakes once without an interval tick after its authority gate settles',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());
 const control=f.transport.computerControl;
 f.transport.computerControl=async(...args)=>{await control(...args);return {ok:true};};
 await f.session.tick();
 // Let the acquisition-owned wake observe a temporary transport fence. The
 // later renewal must own the next wake instead of relying on the 1s interval.
 f.setBlocked(true);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.computations(),0);
 f.setTime(100+COMPUTER_TIMING.renewAfterMs+1);f.setBlocked(false);
 await f.session.tick();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.controls.filter(value=>value.action==='renew').length,1);
 assert.equal(f.computations(),1);
 f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.submissions(),1);assert.equal(f.saved.length,1);
});

test('ordinary same-scope revision invalidation preserves only an idle gameplay runtime',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());await f.session.tick();
 const work=f.session.tick();f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await work;
 f.advanceRevision();const next=f.session.tick();await Promise.resolve();
 const cancellation=f.cancelEvents.findLast(event=>event.reason==='position-or-control-changed');
 assert.deepEqual(cancellation?.options,{preserveIdle:true});
 f.session.suspend();await next;
});

test('only repeated raw progress may defer presentation while phase and authority notifications remain immediate',async t=>{
 const events=[],f=fixture({onChange:event=>events.push(event)});t.after(()=>f.session.destroy());await f.session.tick();
 const work=f.session.tick();events.length=0;
 f.progress({phase:'computing',work:1});assert.equal(events.at(-1).presentation,'immediate');assert.equal(f.session.snapshot().phase,'computing');
 f.progress({phase:'computing',work:2});assert.equal(events.at(-1).presentation,'progress');assert.equal(f.session.snapshot().progress.work,2,'progress state is published synchronously');
 f.progress({phase:'checking',work:3});assert.equal(events.at(-1).presentation,'immediate');assert.equal(f.session.snapshot().phase,'checking');
 f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await work;assert.equal(events.at(-1).presentation,'immediate');assert.equal(f.session.snapshot().phase,'idle');assert.equal(f.submissions(),1);
});

test('an unchanged busy tick renders elapsed state once without suppressing authority work',async t=>{
 const events=[],f=fixture({onChange:event=>events.push(event)});t.after(()=>f.session.destroy());await f.session.tick();
 const work=f.session.tick();
 // Settle a genuine renewal first, keeping the observed tick free of new
 // control work while computation remains pending beyond the detail boundary.
 f.setTime(100+COMPUTER_TIMING.detailAfterMs+1);await f.session.tick();await new Promise(resolve=>setImmediate(resolve));
 const controls=f.controls.length;events.length=0;
 f.setTime(100+COMPUTER_TIMING.detailAfterMs+2);await f.session.tick();
 assert.equal(f.controls.length,controls);assert.equal(events.length,1);assert.notEqual(events[0]?.presentation,'progress');
 assert.ok(f.session.snapshot().elapsedMs>COMPUTER_TIMING.detailAfterMs);
 f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await work;assert.equal(f.submissions(),1);
});

test('connection recovery defers computer work before calculation without saving or submitting', async t => {
  const f = fixture(); t.after(() => f.session.destroy()); await f.session.tick();
  f.setBlocked(true); const waiting = f.session.tick(), computationsBeforeReady = f.computations();
  if (computationsBeforeReady) f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});
  await waiting;
  assert.equal(computationsBeforeReady, 0); assert.deepEqual(f.saved, []); assert.equal(f.submissions(), 0);
  f.setBlocked(false); const work = f.session.tick();
  f.pending().resolve({result:{status:'ready',action:{type:'pass'}}}); await work;
  assert.equal(f.computations(), 1); assert.equal(f.submissions(), 1);
});

for (const boundary of ['calculation', 'proof persistence']) test(`recovery during ${boundary} retains completed evidence and admits only after authority settles`, async t => {
  const f = fixture(); t.after(() => f.session.destroy()); await f.session.tick();
  if (boundary === 'proof persistence') {
    const save = f.transport.decisionAttempt;
    f.transport.decisionAttempt = async (...args) => { await save(...args); f.setBlocked(true); };
  }
  const work = f.session.tick();
  if (boundary === 'calculation') f.setBlocked(true);
  f.pending().resolve({result:{status:'ready',action:{type:'pass'}}}); await work;
  assert.equal(f.saved.length, 1); assert.equal(f.saved[0].attempt.outcome, 'ready');
  assert.equal(f.submissions(), 0); assert.notEqual(f.session.snapshot().phase, 'recovery');
  await f.session.tick(); assert.equal(f.computations(), 1);
  f.transport.decisionAttempt = async (_, value) => f.saved.push(value);
  const original=structuredClone(f.saved[0]);
  f.setBlocked(false); const resumed=f.session.tick();
  if(f.computations()>1)f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});
  await resumed;
  assert.equal(f.computations(), 1, 'a temporary fence cannot start another calculation');
  assert.equal(f.submissions(), 1); assert.equal(f.saved.length, 1);
  assert.deepEqual(f.saved[0],original,'the acknowledged completed attempt remains unchanged');
});

test('a recovery race at durable admission defers only an unadmitted command', async t => {
  const f = fixture(); t.after(() => f.session.destroy()); await f.session.tick();
  let calls = 0;
  f.transport.applyGameAction = async () => {
    calls++;
    if (calls === 1) { f.setBlocked(true); throw Object.assign(Error('sync_recovering'), {code:'sync_recovering'}); }
    return {committed:Promise.resolve()};
  };
  const work = f.session.tick(); f.pending().resolve({result:{status:'ready',action:{type:'pass'}}}); await work;
  assert.equal(calls, 1); assert.equal(f.saved[0].attempt.outcome, 'ready');
  assert.notEqual(f.session.snapshot().phase, 'recovery');
  await f.session.tick(); assert.equal(f.computations(), 1);
  const original=structuredClone(f.saved[0]);
  f.setBlocked(false); const resumed=f.session.tick();
  if(f.computations()>1)f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});
  await resumed;
  assert.equal(calls, 2); assert.equal(f.computations(), 1);
  assert.deepEqual(f.saved,[original],'an unadmitted recovery fence retains the exact proof');
});

test('a rejected committed command remains terminal even with the recovery error code', async t => {
  const f = fixture(); t.after(() => f.session.destroy()); await f.session.tick();
  f.transport.applyGameAction = async () => ({committed:Promise.reject(Object.assign(Error('sync_recovering'), {code:'sync_recovering'}))});
  const work = f.session.tick(); f.pending().resolve({result:{status:'ready',action:{type:'pass'}}}); await work;
  assert.equal(f.session.snapshot().phase, 'recovery');
  await f.session.tick(); assert.equal(f.computations(), 1);
});

test('an invalid proof persistence failure remains terminal rather than becoming an unadmitted move retry', async t => {
  const f = fixture(); t.after(() => f.session.destroy()); await f.session.tick();
  f.transport.decisionAttempt = async () => { throw Object.assign(Error('invalid_attempt'), {code:'invalid_attempt'}); };
  const work = f.session.tick(); f.pending().resolve({result:{status:'ready',action:{type:'pass'}}}); await work;
  assert.equal(f.session.snapshot().phase,'recovery'); assert.equal(f.submissions(),0);
  await f.session.tick(); assert.equal(f.computations(),1);
});

test('a game change while recovery delays a saved result never submits the old position', async t => {
  const f = fixture(); t.after(() => f.session.destroy()); await f.session.tick();
  let release, saving;
  const startedSaving = new Promise(resolve => { saving = resolve; });
  f.transport.decisionAttempt = async (_, value) => { f.saved.push(value); await new Promise(resolve => { release = resolve; saving(); }); };
  const work = f.session.tick(); f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});
  await startedSaving;
  f.setBlocked(true); f.switchGame(); release(); await work;
  assert.equal(f.submissions(),0); assert.equal(f.computations(),1);
  await f.session.tick(); assert.equal(f.computations(),1);
});
test('detailed disclosure begins at five seconds without cancelling progressing work', async () => {
  const f = fixture(); await f.session.tick(); const computation = f.session.tick();
  f.setTime(5099); assert.equal(f.session.snapshot().detailed, false);
  f.setTime(5100); assert.equal(f.session.snapshot().detailed, true);
  assert.equal(f.submissions(), 0);
  f.session.suspend(); await computation; f.session.destroy();
});
test('leaving a game terminates owned computation, preserves the attempt, and never submits its result', async () => {
  const f = fixture(); await f.session.tick(); const computation = f.session.tick();
  const late = f.pending(); f.hide(); await f.session.tick();
  late.resolve({ result: { status: 'ready', action: { type: 'pass' } } }); await computation;
  assert.equal(f.submissions(), 0); assert.ok(f.cancellations() > 0);
  assert.equal(f.saved.at(-1).attempt.outcome, 'unfinished'); f.session.destroy();
});
test('a result is saved before it is submitted through the durable command path', async () => {
  const f = fixture(); await f.session.tick(); const computation = f.session.tick();
  f.pending().resolve({ result: { status: 'ready', action: { type: 'pass' } } }); await computation;
  assert.equal(f.saved.length, 1); assert.equal(f.saved[0].kind, 'computer'); assert.equal(f.submissions(), 1);
  f.session.destroy();
});

test('a confirmed pause clears a stale control error while preserving its unfinished attempt', async () => {
  const f = fixture(); await f.session.tick(); const computation = f.session.tick();
  f.pending().reject(Error('computer_control_changed')); await computation;
  assert.equal(f.session.snapshot().phase, 'recovery');
  f.game().computer.paused = true; await f.session.tick();
  assert.equal(f.session.snapshot().phase, 'paused');
  assert.equal(f.session.snapshot().message, null);
  const view = renderComputerProgress({ ...f.game(), canControlComputer: true }, f.session.snapshot());
  assert.match(view, /Babs is paused/);
  assert.doesNotMatch(view, /computer_control_changed/);
  assert.equal(f.saved.at(-1).attempt.reason, 'computer_control_changed');
  assert.equal(f.saved.at(-1).attempt.outcome, 'unfinished');
  f.session.destroy();
});

test('takeover reconciles a pending accepted move even when reconciliation clears the pending slot', async () => {
  const f = fixture(), order = [];
  let settle, submitted;
  const acknowledged = new Promise(resolve => { settle = resolve; });
  const sent = new Promise(resolve => { submitted = resolve; });
  f.transport.applyGameAction = async () => { submitted(); return { committed: acknowledged }; };
  await f.session.tick(); const computation = f.session.tick();
  f.pending().resolve({ result: { status: 'ready', action: { type: 'pass' } } });
  await sent; await Promise.resolve();
  f.transport.reconcileGame = async () => { order.push('reconcile'); settle(); await computation; order.push('accepted'); };
  const originalControl = f.transport.computerControl;
  f.transport.computerControl = async (id, request) => { order.push(request.action); return originalControl(id, request); };
  await f.session.action('takeover');
  assert.deepEqual(order, ['reconcile', 'accepted', 'takeover']);
  assert.equal(f.game().computer.takeoverTurn, 0);
  f.session.destroy();
});

test('analysis waiting for pause cannot start after account suspension', async () => {
  const f = fixture(); await f.session.tick();
  let finishPause;
  const original = f.transport.computerControl;
  f.transport.computerControl = async (id, value) => {
    if (value.action === 'pause') await new Promise(resolve => { finishPause = resolve; });
    return original(id, value);
  };
  const analysis = f.session.analyze(f.game().board.state, 'initial');
  f.logout(); finishPause(); await analysis;
  assert.equal(f.pending(), null); assert.equal(f.session.snapshot().analysis, null);
  f.session.destroy();
});
test('completed private analysis is scoped to the game and cleared on account suspension', async () => {
  for (const change of ['logout', 'switchGame']) {
    const f = fixture();
    const work = f.session.analyze(f.game().board.state, 'initial');
    f.pending().resolve({ result: { status: 'ready', action: { type: 'pass' } } }); await work;
    assert.equal(f.session.snapshot().analysis.phase, 'complete');
    f[change](); assert.equal(f.session.snapshot().analysis, null);
    assert.equal(f.saved[0].kind, 'analysis'); f.session.destroy();
  }
});

test('undo resume waits for an acquisition already started by another tick', async () => {
  for (const viaTick of [true, false]) {
    const f = fixture();
    f.game().computer.paused = true;
    f.game().computer.generation = 3;
    let serverControl = structuredClone(f.game().computer);
    const requests = [];
    let release;
    const held = new Promise(resolve => { release = resolve; });
    f.transport.computerControl = async (id, request) => {
      requests.push({ action: request.action, generation: request.generation });
      serverControl = changeComputerControl(serverControl, { ...request, ownerId: 'owner', authContextId: 'session', now: 100, turnIndex: 0 });
      if (request.action === 'acquire') await held;
      Object.assign(f.game().computer, structuredClone(serverControl));
    };
    const acquisition = f.session.tick();
    const resumed = (async () => {
      if (viaTick) await f.session.tick();
      await f.session.action('resume');
    })();
    // Observe the pending outcome without producing an unhandled rejection.
    let result;
    const settled = resumed.then(() => { result = 'passed'; }, error => { result = error.message; });
    await Promise.resolve(); await Promise.resolve();
    const beforeRelease = [...requests];
    release(); await acquisition; await settled;
    assert.deepEqual(beforeRelease, [{ action: 'acquire', generation: 3 }]);
    assert.equal(result, 'passed');
    assert.deepEqual(requests, [{ action: 'acquire', generation: 3 }, { action: 'resume', generation: 4 }]);
    assert.equal(f.game().computer.paused, false);
    assert.equal(f.game().computer.generation, 5);
    assert.equal(f.session.snapshot().phase, 'idle');
    f.session.destroy();
  }
});

test('a control waiting for acquisition never resumes a changed account or game', async () => {
  for (const change of ['logout', 'switchGame']) {
    const f = fixture(), requests = [];
    let release;
    const held = new Promise(resolve => { release = resolve; });
    f.transport.computerControl = async (_, request) => { requests.push(request.action); await held; };
    const acquisition = f.session.tick();
    const resume = f.session.action('resume');
    await Promise.resolve(); f[change](); release();
    await acquisition; await resume;
    assert.deepEqual(requests, ['acquire']);
    f.session.destroy();
  }
});

test('a rejected acquisition does not send or retry resume', async () => {
  const f = fixture(), requests = [];
  f.transport.computerControl = async (_, request) => { requests.push(request.action); throw Error('computer_device_busy'); };
  const acquisition = f.session.tick();
  const resume = f.session.action('resume');
  await acquisition;
  await assert.rejects(resume, /computer_control_changed/);
  assert.deepEqual(requests, ['acquire']);
  assert.equal(f.session.snapshot().phase, 'recovery');
  f.session.destroy();
});

test('guest play permission does not grant private analysis',async()=>{
 const f=fixture({canAnalyze:false});
 await assert.rejects(f.session.analyze(f.game().board.state),/Sign in/);
 assert.equal(f.pending(),null);assert.deepEqual(f.saved,[]);
 f.session.destroy();
});

test('undo reacquires control after an obsolete in-flight renewal settles', async () => {
  const f = fixture();
  f.game().computer.paused = true;
  await f.session.tick();
  const originalControl = f.transport.computerControl;
  const requests = [];
  let rejectRenewal, renewalStarted;
  const started = new Promise(resolve => { renewalStarted = resolve; });
  f.transport.computerControl = async (id, request) => {
    requests.push(request.action);
    if (request.action === 'renew') {
      renewalStarted();
      return new Promise((_, reject) => { rejectRenewal = reject; });
    }
    return originalControl(id, request);
  };
  f.setTime(6100);
  await f.session.tick(); await started;
  // The committed undo advances the control generation and removes its lease.
  f.game().computer.generation++;
  f.game().computer.lease = null;
  const restored = f.session.tick();
  rejectRenewal(Error('computer_control_changed'));
  await restored;
  await f.session.action('resume');
  assert.deepEqual(requests, ['renew', 'acquire', 'resume']);
  assert.equal(f.game().computer.paused, false);
  f.session.destroy();
});

for (const action of ['pause', 'resume', 'switch']) test(`automatic renewal waits for ${action} acknowledgement`, async () => {
  const f = fixture();
  f.game().computer.seats = { p1: null, p2: 'babs' };
  f.game().computer.paused = action === 'resume';
  await f.session.tick();
  let server = structuredClone(f.game().computer), acknowledge, started;
  const held = new Promise(resolve => { acknowledge = resolve; });
  const sent = new Promise(resolve => { started = resolve; });
  const requests = [], failures = [];
  f.transport.computerControl = async (_, request) => {
    requests.push({ action: request.action, generation: request.generation });
    try {
      server = changeComputerControl(server, { ...request, ownerId: 'owner', authContextId: 'session', now: 6100, turnIndex: 0 });
      if (request.action === action) { started(); await held; }
      Object.assign(f.game().computer, structuredClone(server));
    } catch (error) { failures.push(error.message); throw error; }
  };
  const command = f.session.action(action); await sent;
  f.setTime(6100);
  const tick = f.session.tick();
  await Promise.resolve(); await Promise.resolve();
  const beforeAcknowledgement = [...requests];
  acknowledge(); await command; await tick;
  assert.deepEqual(beforeAcknowledgement, [{ action, generation: 1 }]);
  assert.deepEqual(failures, []);
  await f.session.tick(); await Promise.resolve();
  assert.equal(requests.at(-1).action, 'renew');
  assert.equal(requests.at(-1).generation, 2);
  f.session.destroy();
});

test('a rejected control releases the automatic-work guard without replaying it', async () => {
  const f = fixture(); f.game().computer.paused = true; await f.session.tick();
  const original = f.transport.computerControl, requests = [];
  f.transport.computerControl = async (id, request) => {
    requests.push(request.action);
    if (request.action === 'pause') throw Error('control-request-failed');
    return original(id, request);
  };
  await assert.rejects(f.session.action('pause'), /control-request-failed/);
  f.setTime(6100); await f.session.tick(); await Promise.resolve();
  assert.deepEqual(requests, ['pause', 'renew']);
  f.session.destroy();
});

for (const rejected of [false, true]) test(`history mutation fences automatic renewal until settlement (rejected=${rejected})`, async () => {
  const f = fixture();
  f.game().computer.seats = { p1: null, p2: 'babs' };
  await f.session.tick(); await f.session.action('pause');
  const original = f.transport.computerControl, requests = [];
  f.transport.computerControl = async (id, request) => { requests.push(request.action); return original(id, request); };
  let settle, started;
  const held = new Promise(resolve => { settle = resolve; });
  const sent = new Promise(resolve => { started = resolve; });
  const mutation = f.session.withMutation(async () => {
    started(); await held;
    if (rejected) throw Error('undo-rejected');
    f.game().computer.generation++; f.game().computer.lease = null;
  });
  const outcome = mutation.catch(error => error.message);
  await sent; f.setTime(6100); await f.session.tick();
  const beforeAcknowledgement = [...requests];
  settle(); const result = await outcome;
  assert.deepEqual(beforeAcknowledgement, []);
  assert.equal(result, rejected ? 'undo-rejected' : undefined);
  await f.session.tick(); await Promise.resolve();
  assert.deepEqual(requests, [rejected ? 'renew' : 'acquire']);
  f.session.destroy();
});

test('a routine lease renewal retains a completed calculation until its receipt settles',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());await f.session.tick();
 const control=f.transport.computerControl;let release;
 f.transport.computerControl=async(...args)=>{
  if(args[1].action==='renew'){f.setBlocked(true);await new Promise(resolve=>{release=resolve;});}
  await control(...args);f.setBlocked(false);
 };
 const work=f.session.tick();assert.equal(f.computations(),1);
 f.setTime(5200);await f.session.tick();
 while(!release)await Promise.resolve();
 f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});
 for(let i=0;i<10;i++)await Promise.resolve();
 assert.equal(f.submissions(),0);assert.equal(f.computations(),1);
 release();await work;
 assert.equal(f.submissions(),1);assert.equal(f.computations(),1);
});

test('phase clocks include proof saving, survive same-phase ticks and accept zero-based clocks', async () => {
  const f=fixture({modelId:OCTOBER_2026_COMPUTER_MODEL.id}); f.setTime(0); await f.session.tick(); const computation=f.session.tick();
  assert.equal(f.session.snapshot().startedAt,0);
  f.setTime(5000); f.progress({phase:'computing'});
  assert.equal(f.session.snapshot().elapsedMs,5000); assert.equal(f.session.snapshot().phaseElapsedMs,0);
  f.setTime(5100); f.progress({phase:'computing'});
  assert.equal(f.session.snapshot().phaseElapsedMs,100);
  let finishProof; const proofSaved=new Promise(resolve=>{finishProof=resolve});
  f.transport.decisionAttempt=async()=>proofSaved;
  f.pending().resolve({result:{status:'ready',action:{type:'pass'}}}); await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.session.snapshot().phase,'saving');
  f.setTime(15100); assert.equal(f.session.snapshot().phaseElapsedMs,10000);
  assert.equal(f.submissions(),0); finishProof(); await computation;
  assert.equal(f.submissions(),1); f.session.destroy();
});

for (const phase of ['recovery', 'slow']) for (const change of ['switchGame', 'changeAccount', 'changeTransport']) {
  test(`${phase} feedback cannot follow ${change} before tick or during lease acquisition`, async () => {
    const f = fixture();
    await f.session.tick(); const previousWork = f.session.tick();
    if (phase === 'recovery') {f.pending().reject(Error('previous-game-error')); await previousWork;}
    else {f.setTime(31_100); f.progress({phase:'looking-ahead'});}
    assert.equal(f.session.snapshot().phase, phase === 'recovery' ? 'recovery' : 'looking-ahead');
    if (phase === 'slow') assert.equal(f.session.snapshot().elapsedMs, 31_000);
    f[change](); f.game().computer.lease = null;
    const clean = () => {
      const status = f.session.snapshot();
      assert.equal(status.phase, 'idle'); assert.equal(status.message, undefined);
      assert.equal(status.profile, undefined); assert.equal(status.elapsedMs, 0);
      assert.equal(status.phaseElapsedMs, 0); assert.equal(status.detailed, false);
    };
    clean();
    f.progress({phase:'checking'}); clean();
    let release, started;
    const held = new Promise(resolve => {release = resolve;});
    const sent = new Promise(resolve => {started = resolve;});
    const originalControl = f.transport.computerControl;
    f.transport.computerControl = async (id, request) => {
      if (request.action === 'acquire') {started(); await held;}
      return originalControl(id, request);
    };
    const acquisition = f.session.tick(); await sent; clean();
    release(); await acquisition; await previousWork;
    await Promise.resolve();await Promise.resolve();await Promise.resolve();
    // A successful acquisition wakes the new owner scope without waiting for
    // the fallback interval, including when its key resembles old feedback.
    assert.equal(f.session.snapshot().phase, 'preparing');
    assert.equal(f.session.snapshot().elapsedMs, 0);
    const computations=f.computations();await f.session.tick();assert.equal(f.computations(),computations);
    f.session.suspend();f.session.destroy();
  });
}

test('accepted revision updates retain the same owner scope and saving clock', async () => {
  const f = fixture(); let acknowledge, submitted;
  const committed = new Promise(resolve => {acknowledge = resolve;});
  const sent = new Promise(resolve => {submitted = resolve;});
  f.transport.applyGameAction = async () => {submitted(); return {committed};};
  await f.session.tick(); const work = f.session.tick();
  f.pending().resolve({result:{status:'ready', action:{type:'pass'}}}); await sent;
  f.setTime(10_100); f.game().gameplayRevision++;
  await f.session.tick();
  assert.equal(f.session.snapshot().phase, 'saving');
  assert.equal(f.session.snapshot().elapsedMs, 10_000);
  assert.equal(f.session.snapshot().phaseElapsedMs, 10_000);
  acknowledge(); await work; f.session.destroy();
});

test('explicit undo claims a reloaded device lease, while normal ticks never switch it', async () => {
  const f = fixture(), requests = [];
  f.game().computer.lease = {deviceId:'previous-page',authContextId:'session',expiresAt:10_000};
  const original = f.transport.computerControl;
  f.transport.computerControl = async (id, request) => {requests.push({action:request.action,generation:request.generation}); return original(id,request);};
  await f.session.tick(); await f.session.tick();
  assert.equal(f.session.snapshot().phase, 'other-device'); assert.deepEqual(requests, []);
  let undone = 0;
  assert.equal(await f.session.withMutation(async () => {
    await f.session.action('pause'); undone++;
    f.game().gameplayRevision++; f.game().computer.generation++; f.game().computer.lease = null;
    return true;
  }), true);
  assert.equal(undone, 1);
  assert.deepEqual(requests, [{action:'switch',generation:0},{action:'pause',generation:1}]);
  await f.session.tick(); await f.session.action('resume');
  assert.deepEqual(requests.slice(2), [{action:'acquire',generation:3},{action:'resume',generation:4}]);
  assert.equal(f.game().computer.paused, false); f.session.destroy();
});

for (const change of ['switchGame', 'changeAccount', 'changeTransport', 'foreignOwner']) {
  test(`an explicit undo lease claim cannot continue after ${change}`, async () => {
    const f = fixture(), requests = [];
    f.game().computer.lease = {deviceId:'previous-page',authContextId:'session',expiresAt:10_000};
    let release, started, mutations = 0;
    const held = new Promise(resolve => {release=resolve;});
    const sent = new Promise(resolve => {started=resolve;});
    f.transport.computerControl = async (_id, request) => {requests.push(request.action);started();await held;};
    const mutation = f.session.withMutation(async () => {mutations++;});
    await sent;
    if (change === 'foreignOwner') f.game().computer.ownerId='another-owner'; else f[change]();
    release(); assert.equal(await mutation, false);
    assert.deepEqual(requests, ['switch']); assert.equal(mutations,0); f.session.destroy();
  });
}

test('undo never claims foreign ownership or retries a rejected generation', async () => {
  const f = fixture(); let mutations=0, requests=0;
  f.game().computer.ownerId='another-owner';
  f.transport.computerControl=async()=>{requests++;throw Error('computer_control_changed');};
  assert.equal(await f.session.withMutation(async()=>{mutations++;}),false);
  assert.equal(requests,0);
  f.game().computer.ownerId='owner';
  await assert.rejects(f.session.withMutation(async()=>{mutations++;}),/computer_control_changed/);
  assert.equal(requests,1);assert.equal(mutations,0);
  assert.equal(f.session.snapshot().phase,'recovery');f.session.destroy();
});

test('a repeated-position pause cannot relabel its old warning into another game', async () => {
  const f=fixture();f.game().computer.seats={p1:'babs',p2:'tau'};
  await f.session.tick();
  for(let index=0;index<2;index++) {
    const work=f.session.tick();f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await work;
    f.game().gameplayRevision++;
  }
  let release,started;
  const held=new Promise(resolve=>{release=resolve;}),sent=new Promise(resolve=>{started=resolve;});
  f.transport.computerControl=async(_id,request)=>{assert.equal(request.action,'pause');started();await held;};
  const pause=f.session.tick();await sent;f.switchGame();
  release();await pause;
  assert.equal(f.session.snapshot().phase,'idle');assert.equal(f.session.snapshot().message,undefined);
  f.session.destroy();
});

test('failed automatic acquisition records its error and retries with bounded delay without resetting the notice clock',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());enableResume(f);let requests=0;
 f.transport.computerControl=async()=>{requests++;throw Object.assign(Error('request_timeout'),{code:'request_timeout'});};
 await f.session.tick();assert.equal(requests,1);
 assert.equal(f.session.snapshot().activity.lastAcquisitionFailure.code,'request_timeout');
 f.setTime(599);await f.session.tick();assert.equal(requests,1);
 f.setTime(600);await f.session.tick();assert.equal(requests,2);
 f.setTime(30099);assert.equal(f.session.snapshot().activity.showRecoveryNotice,false);
 f.setTime(30100);assert.equal(f.session.snapshot().activity.showRecoveryNotice,true);
 await f.session.tick();assert.equal(f.session.snapshot().activity.waitingMs,30000);
 f.game().gameplayRevision++;assert.equal(f.session.snapshot().activity.waitingMs,0);
 f.setTime(50000);f.hide();assert.equal(f.session.snapshot().activity.waitingMs,0);
 f.show();assert.equal(f.session.snapshot().activity.waitingMs,0);
});

test('actual computation progress resets waiting but repeated progress labels and counts do not',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());await f.session.tick();const work=f.session.tick();
 f.setTime(1000);f.progress({phase:'looking-ahead',work:1});assert.equal(f.session.snapshot().activity.waitingMs,0);
 f.setTime(2000);f.progress({phase:'looking-ahead',work:1});assert.equal(f.session.snapshot().activity.waitingMs,1000);
 f.setTime(3000);f.progress({phase:'looking-ahead'});assert.equal(f.session.snapshot().activity.waitingMs,2000);
 f.setTime(4000);f.progress({phase:'looking-ahead',work:2});assert.equal(f.session.snapshot().activity.waitingMs,0);
 f.session.suspend();await work;
});

function enableResume(f) {
 f.game().sharedReceipts=true;f.game().computerCapabilities=COMPUTER_CAPABILITIES;
 f.transport.reconcileGame=async()=>{};
}

test('explicit resume here transfers control and restores paused manual play with one concurrent request',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());enableResume(f);
 Object.assign(f.game().computer,{paused:true,manual:true,singleStep:true,takeoverTurn:0,lease:{deviceId:'elsewhere',authContextId:'session',expiresAt:10000}});
 const control=f.transport.computerControl;let release,requests=0;
 const gate=new Promise(resolve=>{release=resolve;});
 f.transport.computerControl=async(...args)=>{requests++;assert.equal(args[1].action,'resume-here');await gate;return control(...args);};
 const first=f.session.action('resume-here'),second=f.session.action('resume-here');
 for(let i=0;i<20&&!requests;i++)await Promise.resolve();
 assert.equal(requests,1);assert.equal(f.session.snapshot().activity.label,'Resuming');
 assert.ok(f.session.snapshot().activity.disabledReason);
 release();await Promise.all([first,second]);
 const c=f.game().computer;
 assert.equal(c.lease.deviceId,'device');assert.deepEqual([c.paused,c.manual,c.singleStep,c.takeoverTurn],[false,false,false,null]);
 assert.equal(f.session.snapshot().activity.activeHere,true);
});

test('resume here settles authority first and refuses a new control request while the original delivery remains uncertain',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());enableResume(f);let requests=0,reconciled=0;
 f.setBlocked(true);f.transport.reconcileGame=async()=>{reconciled++;};f.transport.computerControl=async()=>{requests++;};
 await assert.rejects(f.session.action('resume-here'),/sync_recovering/);
 assert.equal(reconciled,1);assert.equal(requests,0);
});

test('resume here requires advertised durable support and cannot follow account or game changes',async t=>{
 for(const change of ['switchGame','changeAccount','changeTransport']) {
  const f=fixture();t.after(()=>f.session.destroy());enableResume(f);let release,requests=0;
  f.transport.reconcileGame=async()=>new Promise(resolve=>{release=resolve;});
  f.transport.computerControl=async()=>{requests++;};
  const work=f.session.action('resume-here');while(!release)await Promise.resolve();
  f[change]();release();await work;assert.equal(requests,0);
 }
 const f=fixture();t.after(()=>f.session.destroy());
 await assert.rejects(f.session.action('resume-here'),/upgrade_required/);
});

test('acquisition failure from a previous game never contaminates current activity',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());let reject;
 f.transport.computerControl=async()=>new Promise((_,r)=>{reject=r;});
 const work=f.session.tick();while(!reject)await Promise.resolve();f.switchGame();reject(Error('old-request-failed'));await work;
 assert.equal(f.session.snapshot().activity.lastAcquisitionFailure,null);
 assert.equal(f.session.snapshot().activity.waitingMs,0);
});

test('transport recovery owns retries without automatic lease requests or extra refreshes',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());let controls=0,loads=0;
 f.transport.computerControl=async()=>{controls++;};f.transport.loadGame=async()=>{loads++;};f.setBlocked(true);
 for(const now of [100,1100,5100,30100]){f.setTime(now);await f.session.tick();}
 assert.equal(controls,0);assert.equal(loads,0);assert.equal(f.computations(),0);
});

test('a failed renewal retains completed work when refreshed authority still owns this tab',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());await f.session.tick();const work=f.session.tick();
 const cancelled=f.cancellations();let renewed=false;
 f.transport.computerControl=async()=>{renewed=true;throw Object.assign(Error('sync_recovering'),{code:'sync_recovering'});};
 f.setTime(5200);await f.session.tick();
 for(let i=0;i<20;i++)await Promise.resolve();
 assert.equal(renewed,true);assert.equal(f.cancellations(),cancelled);
 f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await work;assert.equal(f.submissions(),1);
});

test('destroying a session fences an in-flight explicit recovery before it can acquire',async()=>{
 const f=fixture();enableResume(f);let release,requests=0;
 f.transport.reconcileGame=async()=>new Promise(resolve=>{release=resolve;});f.transport.computerControl=async()=>{requests++;};
 const work=f.session.action('resume-here');while(!release)await Promise.resolve();f.session.destroy();release();await work;
 await f.session.tick();assert.equal(requests,0);
});

test('automatic acquisition reports scoped Resuming and disables recovery until settlement',async t=>{
 const observed=[];let f;f=fixture({onChange:()=>observed.push(f.session.snapshot().activity)});t.after(()=>f.session.destroy());enableResume(f);let acknowledge;
 const control=f.transport.computerControl;f.transport.computerControl=async(...args)=>{await new Promise(resolve=>{acknowledge=resolve;});return control(...args);};
 const work=f.session.tick();while(!acknowledge)await Promise.resolve();
 const activity=f.session.snapshot().activity;assert.equal(activity.label,'Resuming');assert.equal(activity.showResume,true);assert.ok(activity.disabledReason);
 assert.equal(observed.at(-1).label,'Resuming');assert.ok(observed.at(-1).disabledReason);
 acknowledge();await work;assert.equal(observed.at(-1).label,'Active here');
 f.game().computer.lease=null;acknowledge=null;const next=f.session.tick();while(!acknowledge)await Promise.resolve();
 f.switchGame();assert.notEqual(f.session.snapshot().activity.label,'Resuming');acknowledge();await next;assert.notEqual(observed.at(-1).label,'Resuming');
});

for(const change of ['switchGame','changeAccount','changeTransport'])test(`completed calculation waiting for renewal cannot follow ${change}`,async t=>{
 const f=fixture();t.after(()=>f.session.destroy());await f.session.tick();
 const control=f.transport.computerControl;let release;
 f.transport.computerControl=async(...args)=>{
  if(args[1].action==='renew'){f.setBlocked(true);await new Promise(resolve=>{release=resolve;});}
  await control(...args);f.setBlocked(false);
 };
 const work=f.session.tick();f.setTime(5200);await f.session.tick();
 while(!release)await Promise.resolve();
 f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});
 for(let i=0;i<10;i++)await Promise.resolve();
 f[change]();release();await work;
 assert.equal(f.submissions(),0);assert.equal(f.computations(),1);
 assert.equal(f.session.snapshot().phase,'idle');
});

function phaseDeadlineFixture() {
 const deadlines=new Map();let sequence=0,changes=0;
 const timers={setInterval(){return 1;},clearInterval(){},setTimeout(callback,delay){const id=++sequence;deadlines.set(id,{callback,delay});return id;},clearTimeout(id){deadlines.delete(id);}};
 const f=fixture({timers,onChange:()=>changes++});
 return {...f, deadlines, changes:()=>changes, fire(){const [id,entry]=[...deadlines][0];deadlines.delete(id);entry.callback();}};
}

test('snapshot shares its presentation context but preserves the ongoing lease authority read', t => {
 const f=fixture();t.after(()=>f.session.destroy());
 let reads=f.contextReads();const initial=f.session.snapshot();
 assert.equal(f.contextReads()-reads,2,'one presentation context and one fresh lease authority check');
 assert.equal(initial.phase,'idle');
 f.unresolvedGame();reads=f.contextReads();const absent=f.session.snapshot();
 assert.equal(f.contextReads()-reads,1,'an unresolved game has no lease check or duplicate presentation read');
 assert.equal(absent.phase,'idle');
 f.switchGame();reads=f.contextReads();f.session.snapshot();
 assert.equal(f.contextReads()-reads,2,'the next snapshot reads the new current game instead of caching the prior context');
});

for(const change of ['changeAccount','changeTransport','hide']) test(`snapshot phase scheduling uses the fresh context after ${change}`,async t=>{
 const f=phaseDeadlineFixture();t.after(()=>f.session.destroy());await f.session.tick();const work=f.session.tick();f.progress({phase:'checking'});
 assert.equal(f.deadlines.size,1);f[change]();const reads=f.contextReads();const state=f.session.snapshot();
 assert.equal(f.contextReads()-reads,2,'presentation reuse preserves the separate authority read');
 assert.equal(f.deadlines.size,0,'the new snapshot immediately retires the old phase deadline');
 if(change!=='hide')assert.equal(state.phase,'idle','the previous owner status is not exposed in a replacement scope');
 if(f.pending())f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await work;
});

test('phase label deadline refreshes once at 500ms without a progress update or the five-second tick', async t => {
 const f=phaseDeadlineFixture();t.after(()=>f.session.destroy());await f.session.tick();const work=f.session.tick();
 f.progress({phase:'checking'});assert.equal(f.deadlines.size,1);const first=[...f.deadlines.values()][0];assert.equal(first.delay,500);
 f.setTime(300);f.progress({phase:'checking',completed:1});assert.equal([...f.deadlines.values()][0],first,'same phase progress keeps its deadline');
 const before=f.changes();f.setTime(600);f.fire();assert.equal(f.changes(),before+1);assert.equal(f.session.snapshot().phaseElapsedMs,500);assert.equal(f.deadlines.size,0);
 f.progress({phase:'saving'});assert.equal(f.deadlines.size,1);const previous=[...f.deadlines.values()][0].callback;
 f.setTime(700);f.progress({phase:'checking'});assert.equal(f.deadlines.size,1);const after=f.changes();previous();assert.equal(f.changes(),after,'cancelled phase cannot publish');
 f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await work;assert.equal(f.deadlines.size,0);
});

for (const change of ['switchGame','changeAccount','changeTransport','hide','suspend','destroy']) test(`phase label deadline cannot refresh after ${change}`, async t => {
 const f=phaseDeadlineFixture();t.after(()=>f.session.destroy());await f.session.tick();const work=f.session.tick();f.progress({phase:'checking'});
 const stale=[...f.deadlines.values()][0].callback;
 if(change==='suspend'||change==='destroy')f.session[change]();else f[change]();
 const before=f.changes();f.setTime(600);stale();assert.equal(f.changes(),before);
 if(f.pending())f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await work;
});

test('pending optimistic saving replaces a stale search phase deadline with the real save clock', async t => {
 const f=phaseDeadlineFixture();t.after(()=>f.session.destroy());await f.session.tick();const work=f.session.tick();f.progress({phase:'checking'});
 f.setTime(300);f.game().pendingComputerSaveStartedAt=300;f.game().pendingComputerProfile='tau';f.session.snapshot();
 assert.equal(f.deadlines.size,1);assert.equal([...f.deadlines.values()][0].delay,500);
 const before=f.changes();f.setTime(800);f.fire();assert.equal(f.changes(),before+1);
 delete f.game().pendingComputerSaveStartedAt;f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await work;
});


test('an acknowledged save failure with a retained journal keeps immediate recovery and no phase deadline', async t => {
 const f=phaseDeadlineFixture();t.after(()=>f.session.destroy());await f.session.tick();const work=f.session.tick();
 f.transport.applyGameAction=async()=>{f.game().pendingComputerSaveStartedAt=100;return {committed:Promise.reject(Error('save failed'))};};
 f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await work;
 assert.equal(f.session.snapshot().phase,'recovery');assert.equal(f.deadlines.size,0);
 assert.match(renderComputerProgress({...f.game(),canControlComputer:true},f.session.snapshot()),/Retry/);
});

test('a replacement login cannot claim the previous session lease and acquires only after expiry',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());enableResume(f);await f.session.tick();
 assert.equal(f.session.snapshot().activity.activeHere,true);
 const before=structuredClone(f.game().computer);f.relogin();
 const activity=f.session.snapshot().activity;assert.equal(activity.label,'Waiting');assert.equal(activity.showResume,true);
 await f.session.tick();assert.equal(f.controls.length,1);assert.equal(f.computations(),0);assert.equal(f.submissions(),0);
 assert.deepEqual(f.game().computer,before);
 f.setTime(before.lease.expiresAt+1);await f.session.tick();
 assert.equal(f.controls.length,2);assert.equal(f.controls[1].action,'acquire');
 assert.equal(f.game().computer.generation,before.generation+1);assert.equal(f.session.snapshot().activity.activeHere,true);
 const work=f.session.tick();f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await work;
 assert.equal(f.submissions(),1);assert.equal(f.saved[0].attempt.proof.generation,f.game().computer.generation);
});

test('explicit resume establishes replacement-session ownership without waiting for the old lease',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());enableResume(f);await f.session.tick();
 const before=structuredClone(f.game().computer);f.relogin();await f.session.action('resume-here');
 assert.equal(f.controls.at(-1).action,'resume-here');assert.equal(f.game().computer.generation,before.generation+1);
 assert.deepEqual(f.game().computer.seats,before.seats);assert.equal(f.game().computer.modelId,before.modelId);
 assert.equal(f.session.snapshot().activity.activeHere,true);
});

test('an old scope control acknowledgement cannot establish current local authority',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());let release;
 const control=f.transport.computerControl;f.transport.computerControl=async(...args)=>{await new Promise(resolve=>{release=resolve;});return control(...args);};
 const work=f.session.tick();while(!release)await Promise.resolve();f.relogin();release();await work;
 assert.equal(f.session.snapshot().activity.activeHere,false);assert.equal(f.session.snapshot().activity.showResume,true);
 assert.equal(f.computations(),0);assert.equal(f.submissions(),0);
});

test('a visible unresolved game route clears the old computer phase deadline without dereferencing a missing snapshot',async t=>{
 const f=phaseDeadlineFixture();t.after(()=>f.session.destroy());await f.session.tick();const work=f.session.tick();
 f.progress({phase:'checking'});assert.equal(f.deadlines.size,1);
 const stale=[...f.deadlines.values()][0].callback;
 // Navigation has a visible/authenticated game route before its snapshot exists.
 // The transport still owns the old game so its lease can be released safely.
 f.unresolvedGame();
 assert.doesNotThrow(()=>f.session.snapshot());assert.equal(f.deadlines.size,0);
 const before=f.changes();stale();assert.equal(f.changes(),before);
 await assert.doesNotReject(f.session.tick());await work;
 const status=f.session.snapshot();assert.equal(status.phase,'idle');assert.equal(status.phaseStartedAt,undefined);
 assert.equal(f.deadlines.size,0);assert.equal(f.submissions(),0);
 const after=f.changes();f.setTime(600);assert.doesNotThrow(stale);assert.equal(f.changes(),after);
});


test('slow completed calculation renews through acknowledged control before saving and submitting', async t => {
 const f=fixture({modelId:OCTOBER_2026_COMPUTER_MODEL.id});t.after(()=>f.session.destroy());await f.session.tick();
 const order=[],control=f.transport.computerControl;
 f.transport.computerControl=async(...args)=>{order.push(args[1].action);return control(...args);};
 f.transport.decisionAttempt=async(_,value)=>{order.push('save');f.saved.push(value);await Promise.resolve();f.setTime(16000);};
 f.transport.applyGameAction=async()=>{order.push('apply');assert.ok(f.game().computer.lease.expiresAt>16000,'submission requires a live acknowledged lease');return {committed:Promise.resolve()};};
 const work=f.session.tick();f.setTime(14500);f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await work;
 assert.equal(order.filter(value=>value==='renew').length,1);assert.ok(order.indexOf('renew')<order.indexOf('apply'));assert.equal(f.saved.length,1);assert.equal(f.session.snapshot().phase,'idle');
});

for(const boundary of ['calculation','proof persistence'])test(`lease expiry during ${boundary} retains evidence but never admits a stale proof`,async t=>{
 const f=fixture({modelId:OCTOBER_2026_COMPUTER_MODEL.id});t.after(()=>f.session.destroy());await f.session.tick();
 if(boundary==='proof persistence')f.transport.decisionAttempt=async(_,value)=>{f.saved.push(value);f.setTime(20000);};
 const work=f.session.tick();if(boundary==='calculation')f.setTime(20000);
 f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await work;
 assert.equal(f.submissions(),0);assert.equal(f.saved.length,1);assert.equal(f.saved[0].attempt.outcome,'ready');assert.equal(f.session.snapshot().phase,'idle');
 const oldGeneration=f.saved[0].attempt.proof.generation;f.transport.decisionAttempt=async(_,value)=>f.saved.push(value);
 await f.session.tick();const fresh=f.session.tick();f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await fresh;
 assert.equal(f.submissions(),1);assert.equal(f.computations(),2);assert.ok(f.saved[1].attempt.proof.generation>oldGeneration);assert.notEqual(f.saved[0].attemptId,f.saved[1].attemptId);
});

test('evidence saving that outlasts a successful renewal still cannot submit an expired proof',async t=>{
 const f=fixture({modelId:OCTOBER_2026_COMPUTER_MODEL.id});t.after(()=>f.session.destroy());await f.session.tick();
 f.transport.decisionAttempt=async(_,value)=>{f.saved.push(value);await Promise.resolve();f.setTime(30000);};
 const work=f.session.tick();f.setTime(6000);f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await work;
 assert.equal(f.controls.filter(value=>value.action==='renew').length,1);assert.equal(f.saved[0].attempt.outcome,'ready');assert.equal(f.submissions(),0);assert.equal(f.session.snapshot().phase,'idle');
});

for(const change of ['switchGame','changeAccount','changeTransport'])test(`save-boundary renewal cannot submit completed work after ${change}`,async t=>{
 const f=fixture();t.after(()=>f.session.destroy());await f.session.tick();
 const control=f.transport.computerControl;let release;
 f.transport.computerControl=async(...args)=>{if(args[1].action==='renew')await new Promise(resolve=>{release=resolve;});return control(...args);};
 const work=f.session.tick();f.setTime(6000);f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(typeof release,'function');assert.equal(f.saved[0].attempt.outcome,'ready');
 f[change]();release();await work;assert.equal(f.submissions(),0);assert.equal(f.saved.length,1);
});

test('a newer same-device server lease is acknowledged without waiting for expiry',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());await f.session.tick();
 const originalGeneration=f.game().computer.generation;
 f.game().computer=changeComputerControl(f.game().computer,{ownerId:'owner',authContextId:'session',deviceId:'device',action:'resume-here',generation:originalGeneration,now:100,turnIndex:0});
 const replacementGeneration=f.game().computer.generation;
 f.setBlocked(true);await f.session.tick();assert.equal(f.controls.length,1);assert.equal(f.computations(),0);
 f.setBlocked(false);await f.session.tick();
 assert.equal(f.controls.length,2);assert.equal(f.controls[1].action,'acquire');assert.equal(f.controls[1].generation,replacementGeneration);
 assert.equal(f.game().computer.generation,replacementGeneration);assert.equal(f.session.snapshot().phase,'idle');
 const computation=f.session.tick();assert.equal(f.computations(),1);
 f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await computation;
 assert.equal(f.submissions(),1);assert.equal(f.controls.length,2);
});

test('same-device lease acknowledgement still requires the server authentication context',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());await f.session.tick();
 f.game().computer.generation++;f.game().computer.lease.authContextId='different-session';
 const generation=f.game().computer.generation;await f.session.tick();
 assert.equal(f.controls.length,2);assert.equal(f.controls[1].action,'acquire');
 assert.equal(f.game().computer.generation,generation);assert.equal(f.game().computer.lease.authContextId,'different-session');
 assert.equal(f.computations(),0);assert.equal(f.submissions(),0);
 await f.session.tick();assert.equal(f.controls.length,2);
});

for (const stored of [false, true]) test(`temporary evidence failure reconciles the same attempt without recomputing (already stored=${stored})`, async t => {
  const f = fixture(); t.after(() => f.session.destroy()); await f.session.tick();
  const requests = []; let first = true, record;
  f.transport.decisionAttempt = async (_, value) => {
    requests.push(structuredClone(value));
    if (value.operation === 'read') return { attempt: stored ? record.attempt : null };
    if (first) { first = false; record = structuredClone(value); throw Object.assign(Error('request_timeout'), { code: 'request_timeout' }); }
    assert.deepEqual(value, record); return { ok: true };
  };
  const work = f.session.tick(); f.pending().resolve({ result: { status: 'ready', action: { type: 'pass' } } }); await work;
  assert.equal(f.session.snapshot().phase, 'idle'); assert.equal(f.submissions(), 0);
  assert.equal(requests.length, 1, 'never write conflicting unfinished evidence');
  f.setTime(599); await f.session.tick(); assert.equal(requests.length, 1);
  f.setTime(600); await f.session.tick();
  assert.equal(f.computations(), 1); assert.equal(f.submissions(), 1);
  assert.deepEqual(requests.map(value => value.operation), stored ? ['write', 'read'] : ['write', 'read', 'write']);
  assert.equal(f.session.snapshot().automaticRetry, null);
});


test('a lost evidence response followed by a recovery fence retains the recovered attempt',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());await f.session.tick();
 let record,admission;const requests=[];
 const apply=f.transport.applyGameAction;f.transport.applyGameAction=async value=>{const {admissionGuard,...serializable}=value;admission=structuredClone(serializable);return apply(value);};
 f.transport.decisionAttempt=async(_,value)=>{
  requests.push(structuredClone(value));
  if(value.operation==='write'){record=structuredClone(value);throw Object.assign(Error('request_timeout'),{code:'request_timeout'});}
  f.setBlocked(true);return{attempt:structuredClone(record.attempt)};
 };
 const work=f.session.tick();f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await work;
 f.setTime(600);await f.session.tick();
 assert.equal(f.computations(),1);assert.equal(f.submissions(),0);assert.deepEqual(requests.map(r=>r.operation),['write','read']);
 await f.session.tick();assert.equal(f.submissions(),0,'the fence still owns admission');
 f.setBlocked(false);const resumed=f.session.tick();
 if(f.computations()>1)f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});
 await resumed;
 assert.equal(f.computations(),1);assert.equal(f.submissions(),1);assert.equal(requests.length,2,'no second attempt or rewrite');
 assert.equal(requests[1].attemptId,record.attemptId);assert.deepEqual(requests[0],record);
 assert.equal(admission.computer.attemptId,record.attemptId);assert.deepEqual(admission.computer,record.attempt.proof);assert.deepEqual(admission.action,record.attempt.result.action);
});

for (const stage of ['calculation', 'evidence']) test(`repeated transient ${stage} failures recover with capped backoff`, async t => {
  const f = fixture({modelId:OCTOBER_2026_COMPUTER_MODEL.id}); t.after(() => f.session.destroy()); await f.session.tick();
  let failures = 0;
  if (stage === 'evidence') f.transport.decisionAttempt = async (_, value) => {
    if (value.operation === 'read') return { attempt: null };
    if (failures++ < 7) throw Object.assign(Error('unavailable'), { status: 503 });
    return { ok: true };
  };
  let now = 100;
  for (const delay of [500, 1000, 2000, 4000, 5000, 5000, 5000]) {
    const work = f.session.tick(); await new Promise(resolve => setImmediate(resolve));
    const afterMaintenance = f.session.tick();
    if (stage === 'calculation') f.pending().reject(Object.assign(Error('fetch failed'), { code: 'computer_network_error' }));
    else if (f.computations() === 1 && failures === 0) f.pending().resolve({ result: { status: 'ready', action: { type: 'pass' } } });
    await Promise.all([work, afterMaintenance]);
    const count = f.computations(), writes = failures;
    now += delay - 1; f.setTime(now); await f.session.tick();
    assert.equal(f.computations(), count); assert.equal(failures, writes);
    now++; f.setTime(now);
    assert.notEqual(f.session.snapshot().phase, 'recovery');
  }
  const success = f.session.tick(); await new Promise(resolve => setImmediate(resolve));
  const afterMaintenance = f.session.tick();
  if (stage === 'calculation') f.pending().resolve({ result: { status: 'ready', action: { type: 'pass' } } });
  await Promise.all([success, afterMaintenance]); assert.equal(f.submissions(), 1);
  assert.equal(f.computations(), stage === 'evidence' ? 1 : 8);
});

for (const change of ['switchGame', 'changeAccount', 'changeTransport', 'hide', 'revision', 'generation']) test(`retained evidence cannot submit after ${change}`, async t => {
  const f = fixture(); t.after(() => f.session.destroy()); await f.session.tick();
  f.transport.decisionAttempt = async () => { throw Object.assign(Error('timeout'), { code: 'request_timeout' }); };
  const work = f.session.tick(); f.pending().resolve({ result: { status: 'ready', action: { type: 'pass' } } }); await work;
  if (change === 'revision') f.game().gameplayRevision++;
  else if (change === 'generation') f.game().computer.generation++;
  else f[change]();
  f.setTime(600);
  f.transport.decisionAttempt = async () => ({ ok: true });
  const next = f.session.tick();
  // A fresh eligible game may calculate, but old evidence never directly submits.
  if (f.computations() > 1) f.pending().resolve({ result: { status: 'ready', action: { type: 'pass' } } });
  await next;
  assert.equal(f.submissions(), f.computations() > 1 ? 1 : 0);
});

test('conflicting recovered evidence is terminal and never submits', async t => {
  const f = fixture(); t.after(() => f.session.destroy()); await f.session.tick();
  f.transport.decisionAttempt = async (_, value) => {
    if (value.operation === 'read') return { attempt: { outcome: 'unfinished' } };
    throw Object.assign(Error('lost response'), { code: 'request_timeout' });
  };
  const work = f.session.tick(); f.pending().resolve({ result: { status: 'ready', action: { type: 'pass' } } }); await work;
  f.setTime(600); await f.session.tick();
  assert.equal(f.session.snapshot().phase, 'recovery'); assert.equal(f.submissions(), 0);
});

for (const code of ['rules_cancelled', 'stale_state']) test(`pre-admission ${code} discards evidence and computes a fresh decision`, async t => {
  const f = fixture(); t.after(() => f.session.destroy()); await f.session.tick();
  let calls = 0;
  f.transport.applyGameAction = async () => { if (++calls === 1) throw Object.assign(Error(code), { code }); return { committed: Promise.resolve() }; };
  const first = f.session.tick(); f.pending().resolve({ result: { status: 'ready', action: { type: 'pass' } } }); await first;
  assert.notEqual(f.session.snapshot().phase, 'recovery');
  const next = f.session.tick(); f.pending().resolve({ result: { status: 'ready', action: { type: 'pass' } } }); await next;
  assert.equal(calls, 2); assert.equal(f.computations(), 2); assert.notEqual(f.saved[0].attemptId, f.saved[1].attemptId);
});

test('Retry-After delays evidence recovery longer than the client backoff cap', async t => {
  const f = fixture(); t.after(() => f.session.destroy()); await f.session.tick(); let requests = 0;
  f.transport.decisionAttempt = async (_, value) => {
    requests++; if (requests === 1) throw Object.assign(Error('limited'), { status: 429, retryAfterMs: 10000 });
    return value.operation === 'read' ? { attempt: null } : { ok: true };
  };
  const work = f.session.tick(); f.pending().resolve({ result: { status: 'ready', action: { type: 'pass' } } }); await work;
  f.setTime(10099); await f.session.tick(); assert.equal(requests, 1);
  f.setTime(10100); await f.session.tick(); await new Promise(resolve => setImmediate(resolve)); await f.session.tick(); assert.equal(f.submissions(), 1);
});


for (const error of [{ code: 'request_timeout' }, { status: 503 }]) test(`an admitted gameplay rejection never starts a second computation (${JSON.stringify(error)})`, async t => {
  const f = fixture(); t.after(() => f.session.destroy()); await f.session.tick(); let admissions = 0;
  f.transport.applyGameAction = async () => { admissions++; return { committed: Promise.reject(Object.assign(Error('rejected'), error)) }; };
  const work = f.session.tick(); f.pending().resolve({ result: { status: 'ready', action: { type: 'pass' } } }); await work;
  assert.equal(f.session.snapshot().phase, 'recovery');
  f.setTime(5000); await f.session.tick();
  assert.equal(admissions, 1); assert.equal(f.computations(), 1);
});

test('automatic retry disclosure uses foreground grace and resets on hiding or scope changes', async t => {
  const f = fixture(); t.after(() => f.session.destroy()); await f.session.tick();
  f.transport.decisionAttempt = async () => { throw Object.assign(Error('limited'), { status: 429, retryAfterMs: 60000 }); };
  const work = f.session.tick(); f.pending().resolve({ result: { status: 'ready', action: { type: 'pass' } } }); await work;
  assert.equal(f.session.snapshot().automaticRetry.waitMs, 0);
  f.setTime(4100); assert.equal(f.session.snapshot().automaticRetry.waitMs, 4000);
  f.setTime(15100); assert.equal(f.session.snapshot().automaticRetry.waitMs, 15000);
  f.hide(); assert.equal(f.session.snapshot().automaticRetry, null);
  f.setTime(100000); f.show(); assert.equal(f.session.snapshot().automaticRetry.waitMs, 0);
  f.game().inHistoryMode = true; assert.equal(f.session.snapshot().automaticRetry, null);
  f.setTime(200000); f.game().inHistoryMode = false; assert.equal(f.session.snapshot().automaticRetry.waitMs, 0);
  f.changeAccount(); assert.equal(f.session.snapshot().automaticRetry, null);
});

for (const code of ['invalid_response', 'invalid_attempt', 'storage_reset', 'invalid_credentials']) test(`automatic acquisition stops on terminal ${code}`, async t => {
  const f = fixture(); t.after(() => f.session.destroy()); let requests = 0;
  f.transport.computerControl = async () => { requests++; throw Object.assign(Error(code), { code }); };
  await f.session.tick(); assert.equal(f.session.snapshot().phase, 'recovery');
  f.setTime(5000); await f.session.tick(); assert.equal(requests, 1);
});

for(const status of ['p1_win','p2_win','draw'])test(`completed ${status} starts no automatic lease, calculation or evidence work`,async t=>{
 const f=fixture();t.after(()=>f.session.destroy());f.game().board.state.outcome={status};
 for(const time of [100,20000,120000]){f.setTime(time);await f.session.tick();}
 assert.deepEqual(f.controls,[]);assert.equal(f.computations(),0);assert.equal(f.submissions(),0);assert.deepEqual(f.saved,[]);
 assert.equal(f.session.snapshot().phase,'idle');assert.equal(f.session.snapshot().activity.label,'Game finished');assert.equal(f.session.snapshot().activity.showResume,false);
 for(const action of ['retry','pause','resume','step','switch','takeover','manual'])await f.session.action(action);
 assert.deepEqual(f.controls,[]);
});
for(const status of ['p1_win','p2_win','draw'])test(`explicit History Undo reopens completed ${status} without fabricating computer authority`,async t=>{
 const f=fixture();t.after(()=>f.session.destroy());
 const terminalOutcome={commit:{eventSeq:9,gameplayRevision:0,clientCommandId:'v2:terminal'}};
 f.game().board.state.outcome={status};f.game().terminalOutcome=terminalOutcome;
 await f.session.tick();let mutations=0;
 const reverted=await f.session.withMutation(async()=>{
  mutations++;
  assert.deepEqual(f.game().terminalOutcome,terminalOutcome,'terminal provenance remains authoritative until the durable Undo settles');
  await f.session.action('pause');
  f.game().board.state=createInitialState();delete f.game().terminalOutcome;
  f.game().gameplayRevision++;f.game().computer.generation++;f.game().computer.lease=null;
  return true;
 },{completedUndo:true});
 assert.equal(reverted,true);assert.equal(mutations,1);assert.deepEqual(f.controls,[],'completed Undo does not claim an impossible ongoing-game lease');
 await f.session.tick();await f.session.action('resume');
 assert.deepEqual(f.controls.map(request=>request.action),['acquire','resume']);
 assert.equal(f.game().board.state.outcome.status,'ongoing');assert.equal(f.game().computer.paused,false);
});
test('completed History Undo retains its owner fence',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());f.game().board.state.outcome={status:'p1_win'};
 let mutations=0;f.game().computer.ownerId='another-owner';
 assert.equal(await f.session.withMutation(async()=>{mutations++;},{completedUndo:true}),false);
 assert.equal(mutations,0);assert.deepEqual(f.controls,[]);
});
test('completedUndo admission cannot bypass normal lease authority for an ongoing game',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());let mutations=0;
 assert.equal(await f.session.withMutation(async()=>{mutations++;return true;},{completedUndo:true}),true);
 assert.equal(mutations,1);assert.deepEqual(f.controls.map(request=>request.action),['acquire']);
});
test('completed History Undo cannot cross a newer terminal revision while control settles',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());let release,started,mutations=0;
 const held=new Promise(resolve=>{release=resolve;}),sent=new Promise(resolve=>{started=resolve;});
 const control=f.transport.computerControl;
 f.transport.computerControl=async(...args)=>{if(args[1].action==='acquire'){started();await held;}return control(...args);};
 const acquisition=f.session.tick();await sent;
 f.game().board.state.outcome={status:'draw'};
 const mutation=f.session.withMutation(async()=>{mutations++;},{completedUndo:true});
 f.game().gameplayRevision++;release();await acquisition;
 await assert.rejects(mutation,/computer_control_changed/);
 assert.equal(mutations,0);assert.deepEqual(f.controls.map(request=>request.action),['acquire']);
});
for(const change of ['account','game','revision','generation','model-key'])test(`completed History Undo cannot continue after ${change} changes`,async t=>{
 const f=fixture();t.after(()=>f.session.destroy());let release,started,mutations=0;
 const held=new Promise(resolve=>{release=resolve;}),sent=new Promise(resolve=>{started=resolve;});
 const control=f.transport.computerControl;
 f.transport.computerControl=async(...args)=>{if(args[1].action==='acquire'){started();await held;}return control(...args);};
 const acquisition=f.session.tick();await sent;
 f.game().board.state.outcome={status:'p2_win'};
 const mutation=f.session.withMutation(async()=>{mutations++;},{completedUndo:true});
 if(change==='account')f.changeAccount();
 else if(change==='game')f.switchGame();
 else if(change==='revision')f.game().gameplayRevision++;
 else if(change==='generation')f.game().computer.generation++;
 else f.game().computer.modelId='replacement-model';
 release();await acquisition.catch(()=>{});
 const result=await mutation.then(value=>({value}),error=>({error}));
 assert.equal(mutations,0);assert.deepEqual(f.controls.map(request=>request.action),['acquire']);
 if(change==='account'||change==='game')assert.equal(result.value,false);
 else assert.match(result.error?.message??'',/computer_control_changed/);
});
test('completion after acquiring control stops renewal without issuing a release command',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());await f.session.tick();assert.equal(f.controls.length,1);
 f.game().board.state.outcome={status:'p1_win'};f.setTime(20000);await f.session.tick();const cancellations=f.cancellations();
 await f.session.tick();assert.equal(f.cancellations(),cancellations);assert.deepEqual(f.controls.map(c=>c.action),['acquire']);assert.deepEqual(f.saved,[]);
});
test('completion before queued control admission sends no acquire request',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());const work=f.session.tick();f.game().board.state.outcome={status:'draw'};await work;await f.session.tick();
 assert.deepEqual(f.controls,[]);assert.equal(f.computations(),0);
});
test('completion during calculation cancels obsolete work without writing unfinished evidence',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());await f.session.tick();const work=f.session.tick();assert.equal(f.computations(),1);
 f.game().board.state.outcome={status:'p2_win'};await f.session.tick();await work;
 assert.equal(f.submissions(),0);assert.deepEqual(f.saved,[]);assert.deepEqual(f.controls.map(c=>c.action),['acquire']);assert.equal(f.session.snapshot().phase,'idle');
});
test('a completed game is rechecked after computation even before the next interval tick',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());await f.session.tick();const work=f.session.tick();
 f.game().board.state.outcome={status:'draw'};f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await work;
 assert.deepEqual(f.saved,[]);assert.equal(f.submissions(),0);
});
test('completion during evidence persistence settles the existing write but admits no gameplay',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());await f.session.tick();let release;const gate=new Promise(resolve=>release=resolve);
 f.transport.decisionAttempt=async(_,value)=>{f.saved.push(value);await gate;};
 const work=f.session.tick();f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await new Promise(resolve=>setImmediate(resolve));assert.equal(f.saved.length,1);
 f.game().board.state.outcome={status:'p1_win'};await f.session.tick();release();await work;
 assert.equal(f.submissions(),0);assert.equal(f.saved.length,1);assert.equal(f.saved[0].attempt.outcome,'ready');
});
test('completion leaves an already admitted gameplay handle to its durable owner',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());await f.session.tick();let settle,admissions=0;
 const committed=new Promise(resolve=>settle=resolve);f.transport.applyGameAction=async()=>{admissions++;return{committed};};
 const work=f.session.tick();f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await new Promise(resolve=>setImmediate(resolve));assert.equal(admissions,1);
 f.game().board.state.outcome={status:'p1_win'};await f.session.tick();let finished=false;void work.then(()=>finished=true);await new Promise(resolve=>setImmediate(resolve));assert.equal(finished,false);
 settle();await work;assert.equal(admissions,1);assert.equal(f.saved.length,1);assert.equal(f.session.snapshot().phase,'idle');
});

test('explicit historical analysis remains available after completion without computer-control work',async t=>{
 let finishAnalysis,analysisCancellations=0;const analysisRuntime={compute:()=>new Promise(resolve=>{finishAnalysis=resolve;}),cancel:()=>{analysisCancellations++;}};
 const f=fixture({analysisRuntime});t.after(()=>f.session.destroy());f.game().board.state.outcome={status:'p1_win'};
 const analysis=f.session.analyze(createInitialState());await new Promise(resolve=>setImmediate(resolve));assert.equal(f.computations(),0);
 const previousCancellations=analysisCancellations;await f.session.tick();assert.equal(analysisCancellations,previousCancellations);finishAnalysis({result:{status:'ready',action:{type:'pass'}}});await analysis;
 assert.deepEqual(f.controls,[]);assert.equal(f.saved.length,1);assert.equal(f.saved[0].kind,'analysis');assert.equal(f.session.snapshot().analysis.phase,'complete');
});

 test('explicit Undo reopening keeps the existing paused computer contract',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());f.game().board.state.outcome={status:'p1_win'};await f.session.tick();
 f.game().board.state=createInitialState();f.game().computer.paused=true;f.game().gameplayRevision++;
 await f.session.tick();await f.session.tick();assert.equal(f.session.snapshot().phase,'paused');assert.equal(f.computations(),0);assert.equal(f.submissions(),0);assert.deepEqual(f.saved,[]);
});

test('completed-game historical analysis retains hidden-tab cancellation',async t=>{
 let rejectAnalysis,cancellations=0;const analysisRuntime={compute:()=>new Promise((resolve,reject)=>{rejectAnalysis=reject;}),cancel:()=>{cancellations++;rejectAnalysis?.(Error('cancelled'));}};
 const f=fixture({analysisRuntime});t.after(()=>f.session.destroy());f.game().board.state.outcome={status:'p1_win'};
 const work=f.session.analyze(createInitialState());await new Promise(resolve=>setImmediate(resolve));const before=cancellations;f.hide();await f.session.tick();await work;
 assert.equal(cancellations,before+1);assert.notEqual(f.session.snapshot().analysis.phase,'computing');assert.deepEqual(f.controls,[]);assert.equal(f.computations(),0);
});

test('actual session recovery markup stops projection for retry and resume variants without acting',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());await f.session.tick();
 f.transport.applyGameAction=async()=>{throw Error('stale_state');};const work=f.session.tick();f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await work;
 assert.equal(f.session.snapshot().phase,'recovery');f.game().canControlComputer=true;
 const savedDocument=globalThis.document;t.after(()=>{if(savedDocument===undefined)delete globalThis.document;else globalThis.document=savedDocument;});
 let game={id:'g',moves:[]};t.mock.method(globalThis,'fetch',async url=>new Response(JSON.stringify(url==='/api/auth/session'?{contextId:'ctx'}:{game})));
 t.mock.method(globalThis,'setTimeout',()=>{throw Error('still waiting');});
 const observe=html=>{globalThis.document={querySelector(selector){if(selector==='[data-testid="game-shell"]')return{getAttribute:()=> 'g'};
  // DOM boundary model derives each required attribute from the actual renderer output.
  return selector.split(',').some(part=>[...part.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)].every(([,key,value])=>html.includes(value===undefined?key:`${key}="${value}"`)))?{}:null;
 }};return readProjectedGame({id:'g',expectedComputer:{modelId:'initial-1554',profile:'babs'},wait:true});};
 for(const disabledReason of [null,'disabled']){const html=renderComputerProgress(f.game(),{...f.session.snapshot(),activity:{disabledReason}});assert(html.includes('data-action="computer-branch"'));await assert.rejects(observe(html),/Computer entered recovery/);}
 for(const status of [{phase:'preparing'},{phase:'idle',activity:{showRecoveryNotice:true}},{phase:'idle'}]){const html=renderComputerProgress({...f.game(),computer:{...f.game().computer,paused:status.phase==='idle'&&!status.activity}},status);assert(!html.includes('data-action="computer-branch"'));await assert.rejects(observe(html),/still waiting/);}
 game={id:'g',moves:[{computerProof:{modelId:'initial-1554',profile:'babs'}}]};assert.equal((await observe(renderComputerProgress(f.game(),f.session.snapshot()))).moves.length,1);
});

test('next calculation may overlap saving but only matching acknowledged authority admits its candidate',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());f.game().computer.seats.p2='babs';await f.session.tick();
 let acknowledge,admissions=0;const receipt=new Promise(resolve=>acknowledge=resolve),expected=structuredClone(f.game().board.state);expected.sideToMove='P2';expected.turnIndex=1;
 f.transport.applyGameAction=async()=>admittedHandle(++admissions===1?{state:expected}:{},admissions===1?receipt:Promise.resolve());
 const first=f.session.tick();f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.computations(),2,'next calculation overlaps first receipt wait');assert.equal(f.saved.length,1);assert.equal(admissions,1);
 f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await new Promise(resolve=>setImmediate(resolve));await f.session.tick();assert.equal(admissions,1,'no second command before acknowledgement');
 f.game().board.state=expected;f.game().gameplayRevision=1;await f.session.tick();acknowledge();await first;await f.session.tick();
 assert.equal(f.computations(),2);assert.equal(f.saved.length,2);assert.equal(admissions,2);assert.deepEqual(f.saved[1].attempt.state,expected);assert.notEqual(f.saved[1].attemptId,f.saved[0].attemptId);
});
test('authoritative parent settlement wakes the next eligible admission once without an explicit tick',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());f.game().computer.seats.p2='babs';
 let acknowledge,releaseRenewal,renewalStarted,admissions=0;
 const receipt=new Promise(resolve=>acknowledge=resolve),renewalGate=new Promise(resolve=>releaseRenewal=resolve),renewalSent=new Promise(resolve=>renewalStarted=resolve),expected=structuredClone(f.game().board.state);expected.sideToMove='P2';expected.turnIndex=1;
 const control=f.transport.computerControl;
 f.transport.computerControl=async(id,request)=>{if(request.action==='renew'){renewalStarted();await renewalGate;await control(id,request);return {ok:true};}return control(id,request);};
 f.transport.applyGameAction=async()=>admittedHandle(++admissions===1?{state:expected}:{},admissions===1?receipt:Promise.resolve());
 await f.session.tick();const first=f.session.tick();
 assert.equal(f.computations(),1);
 f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.computations(),2,'speculation may prepare the exact next position while the first receipt is pending');
 f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await new Promise(resolve=>setImmediate(resolve));
 f.setTime(100+COMPUTER_TIMING.renewAfterMs+1);await f.session.tick();await renewalSent;
 f.game().board.state=expected;f.game().gameplayRevision=1;
 releaseRenewal();acknowledge();
 await first;await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.controls.filter(value=>value.action==='renew').length,1);
 assert.equal(f.computations(),2,'concurrent successful wakes cannot duplicate the prepared next calculation');
 assert.equal(f.saved.length,2,'concurrent successful wakes cannot duplicate evidence');
 assert.equal(admissions,2,'the authoritative next command is admitted once without an interval or explicit tick');
 assert.deepEqual(f.saved[1].attempt.state,expected);
});
for(const change of ['position','generation','model','account'])test(`speculation is discarded on mismatched ${change} before another command is admitted`,async t=>{
 const f=fixture();t.after(()=>f.session.destroy());f.game().computer.seats.p2='babs';await f.session.tick();
 let acknowledge,admissions=0;const expected=structuredClone(f.game().board.state);expected.sideToMove='P2';expected.turnIndex=1;
 f.transport.applyGameAction=async()=>admittedHandle({state:expected},new Promise(resolve=>acknowledge=resolve));
 const first=f.session.tick();f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await new Promise(resolve=>setImmediate(resolve));assert.equal(f.computations(),2);
 f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await new Promise(resolve=>setImmediate(resolve));f.game().board.state=structuredClone(expected);f.game().gameplayRevision=1;
 if(change==='position')f.game().board.state.sideToMove='P1';if(change==='generation')f.game().computer.generation++;if(change==='model')f.game().computer.modelId='different';if(change==='account')f.changeAccount();
 await f.session.tick();acknowledge();await first;assert.equal(f.saved.length,1,'candidate has no evidence/admission before authority match');assert.equal(f.session.snapshot().speculation,null);
});


test('an acknowledged owner never automatically takes a newer lease held by another device',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());await f.session.tick();
 f.game().computer=changeComputerControl(f.game().computer,{ownerId:'owner',authContextId:'session',deviceId:'different-device',action:'resume-here',generation:f.game().computer.generation,now:100,turnIndex:0});
 await f.session.tick();assert.equal(f.controls.length,1);assert.equal(f.session.snapshot().phase,'other-device');
 assert.equal(f.game().computer.lease.deviceId,'different-device');assert.equal(f.computations(),0);assert.equal(f.submissions(),0);
});


for(const outcome of ['ongoing','p1_win'])test(`human-only ${outcome} snapshot has no computer projection or redundant lease read`,t=>{
 const f=fixture();t.after(()=>f.session.destroy());f.game().computer=null;f.game().board.state.outcome={status:outcome};
 let projections=0;const original=f.transport.getGameViewModel;f.transport.getGameViewModel=(...args)=>{projections++;return original(...args);};
 const before=f.contextReads(),status=f.session.snapshot();
 assert.equal(status.activity,null);assert.equal(projections,0,'No computer activity can consume this game projection');
 assert.equal(f.contextReads()-before,1,'One fresh presentation context, no computer lease to check');
 f.switchGame();const next=f.session.snapshot();assert.equal(next.activity,null);assert.equal(f.contextReads()-before,2,'Next snapshot still reads its fresh context');
});

test('unresolved and human-to-computer transitions do not cache absence of computer control',t=>{
 const f=fixture();t.after(()=>f.session.destroy());f.unresolvedGame();assert.equal(f.session.snapshot().activity,null);
 f.switchGame();f.game().computer=null;assert.equal(f.session.snapshot().activity,null);
 f.game().computer=createComputerControl('owner',{p1:'babs',p2:null});
 let projections=0;const original=f.transport.getGameViewModel;f.transport.getGameViewModel=(...args)=>{projections++;return original(...args);};
 const before=f.contextReads(),status=f.session.snapshot();
 assert.notEqual(status.activity,null);assert.equal(projections,1,'Actual computer activity gets its live projection');
 assert.equal(f.contextReads()-before,2,'Actual computer activity retains its independent lease-authority read');
 f.game().computer=null;assert.equal(f.session.snapshot().activity,null);assert.equal(projections,1,'Removing computer control does not retain the previous projection consumer');
});

test('new-model response that expires while evidence saves remains recorded but never reaches gameplay admission',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());await f.session.tick();await new Promise(r=>setImmediate(r));
 const original=f.transport.decisionAttempt;f.transport.decisionAttempt=async(...args)=>{await original(...args);f.setTime(15101);};
 f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await new Promise(r=>setImmediate(r));
 assert.equal(f.saved.length,1);assert.equal(f.saved[0].attempt.result.status,'ready');assert.equal(f.submissions(),0);assert.equal(f.session.snapshot().phase,'recovery');
 await f.session.tick();assert.equal(f.computations(),1,'automatic ticks must not replenish exhausted response');
});

test('production-shaped optimistic handle carries same-controller Rush budget into speculation and rejects late prepared admission',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());await f.session.tick();
 let acknowledge,admissions=0;const receipt=new Promise(resolve=>acknowledge=resolve),expected=structuredClone(f.game().board.state);
 expected.continuation={type:'rush',owner:'P1',chainLength:1,rushedPieceIds:[]};
 f.transport.applyGameAction=async()=>{admissions++;const handle=admittedHandle({state:expected},receipt);assert.equal(handle.state,undefined);return handle;};
 const first=f.session.tick();f.setTime(1100);f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.computations(),2,'real result.state starts speculative computation');assert.deepEqual(f.computeRequests()[1].responseBudget,{remainingMilliseconds:14000,localIndex:1});assert.deepEqual(f.computeRequests()[1].state,expected);assert.equal(f.saved.length,1);
 f.setTime(15100);f.pending().resolve({result:{status:'ready',action:{type:'end_turn'}}});await new Promise(resolve=>setImmediate(resolve));
 f.game().board.state=expected;f.game().gameplayRevision=1;acknowledge();await first;await f.session.tick();
 assert.equal(admissions,1,'expired prepared continuation never reaches a second gameplay admission');assert.equal(f.saved.length,1);assert.equal(f.computations(),2,'same response is not recomputed with a new15second allowance');
});

for(const advance of ['epoch-wall-only','monotonic-only'])test(`new model separates lease wall time from response elapsed time: ${advance}`,async t=>{
 let mono=100;const f=fixture({monotonicNow:()=>mono});t.after(()=>f.session.destroy());await f.session.tick();
 const work=f.session.tick();
 if(advance==='epoch-wall-only'){f.setTime(20000);mono=101;}else mono=15100;
 f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});await work;
 assert.equal(f.submissions(),0);assert.equal(f.saved.length,1);
 if(advance==='epoch-wall-only'){
  assert.equal(f.saved[0].attempt.outcome,'ready','one millisecond of monotonic work does not spend15seconds despite the epoch jump');
  assert.equal(f.session.snapshot().phase,'idle','expired lease still prevents admission without misclassifying the calculation');
 }else{
  assert.equal(f.saved[0].attempt.outcome,'unfinished');assert.equal(f.saved[0].attempt.reason,'computer_response_budget');assert.equal(f.session.snapshot().phase,'recovery');
  await f.session.tick();assert.equal(f.computations(),1,'ordinary tick cannot replenish an exhausted response even while the lease wall clock stays fixed');
 }
});

for(const scenario of ['verified-terminal','unknown-terminal','verified-ongoing','legacy-terminal'])test(`optimistic ongoing projection respects FAST terminal speculation hint: ${scenario}`,async t=>{
 const f=fixture({modelId:scenario==='legacy-terminal'?OCTOBER_2026_COMPUTER_MODEL.id:CURRENT_COMPUTER_MODEL.id});t.after(()=>f.session.destroy());
 f.game().computer.seats.p2='babs';await f.session.tick();
 let acknowledge,admissions=0;const receipt=new Promise(resolve=>acknowledge=resolve),projection=structuredClone(f.game().board.state);
 projection.sideToMove='P2';projection.turnIndex=1;
 const predicted=structuredClone(projection);predicted.outcome=scenario==='verified-ongoing'?{status:'ongoing'}:{status:'p1_win',reason:'p2_commander_destroyed'};
 f.transport.applyGameAction=async()=>{admissions++;const handle=admittedHandle({state:projection},receipt);assert.equal(handle.state,undefined);return handle;};
 const first=f.session.tick();f.pending().resolve({result:{status:'ready',action:{type:'pass'},nextState:predicted,nextStateAuthority:'native-prediction',automaticEnding:{kind:scenario==='unknown-terminal'?'unknown':'verified-terminal'}}});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(admissions,1);assert.equal(f.saved.length,1);assert.equal(f.game().board.state.outcome.status,'ongoing','prediction cannot finish the authoritative game');
 const suppress=scenario==='verified-terminal';
 assert.equal(f.computations(),suppress?1:2,'only a verified FAST terminal prediction declines the optimistic next calculation');
 if(!suppress)f.pending().resolve({result:{status:'ready',action:{type:'pass'}}});
 const acknowledged=structuredClone(projection);acknowledged.outcome={status:'p1_win',reason:'p2_commander_destroyed'};
 f.game().board.state=acknowledged;f.game().gameplayRevision=1;acknowledge();await first;await f.session.tick();
 assert.equal(f.computations(),suppress?1:2);assert.equal(admissions,1,'terminal acknowledgement never admits a speculative second command');
 assert.equal(f.game().board.state.outcome.status,'p1_win');
});

import closureResponse from '../../../packages/computer-player/tests/fixtures/closable-rush-response.json' with {type:'json'};
test('legal completion preserves three admitted Rush actions and saves null value through normal guarded evidence admission',async t=>{
 const f=fixture();t.after(()=>f.session.destroy());f.game().computer.seats={p1:null,p2:'babs'};f.game().board.state=structuredClone(closureResponse.initialState);
 const admissions=[],acknowledge=[];
 const after=index=>structuredClone(index<2?closureResponse.acceptedPrefix[index].afterState:index===2?closureResponse.beforeState:closureResponse.expectedAfterState);
 f.transport.applyGameAction=async values=>{
  values.admissionGuard();const index=admissions.length;
  assert.deepEqual(values.action,index<3?closureResponse.acceptedPrefix[index].action:{type:'end_turn'});
  assert.deepEqual(values.state,index===0?closureResponse.initialState:after(index-1));
  admissions.push(structuredClone(values.action));const receipt=new Promise(resolve=>acknowledge.push(resolve));return admittedHandle({state:after(index)},receipt);
 };
 await f.session.tick();await new Promise(resolve=>setImmediate(resolve));
 for(let index=0;index<3;index++){
  f.setTime((index+1)*3000);f.pending().resolve({result:{status:'ready',reason:'search',action:closureResponse.acceptedPrefix[index].action,value:.375}});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(admissions.length,index+1);
  f.game().board.state=after(index);f.game().gameplayRevision=index+1;acknowledge[index]();await new Promise(resolve=>setImmediate(resolve));
 }
 assert.equal(f.computations(),4);assert.deepEqual(f.computeRequests().map(request=>request.responseBudget.localIndex),[0,1,2,3]);
 assert.deepEqual(f.computeRequests().map(request=>request.responseBudget.remainingMilliseconds),[15000,12100,9100,6100]);
 f.setTime(15000);f.pending().resolve({result:{status:'ready',reason:'native-legal-completion',action:{type:'end_turn'},value:null,valueSource:'not-evaluated',policy:[],actions:[],nodes:0,simulations:0,legalCompletion:{kind:'validated-rush-end-turn',beforeHash:closureResponse.beforeHash,inventoryComplete:false,selectionBasis:'native-legality'}}});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(admissions.length,4);
 f.game().board.state=after(3);f.game().gameplayRevision=4;acknowledge[3]();await new Promise(resolve=>setImmediate(resolve));await f.session.tick();
 assert.equal(f.computations(),4);assert.equal(admissions.length,4);assert.deepEqual(admissions.slice(0,3),closureResponse.acceptedPrefix.map(row=>row.action));
 assert.equal(f.saved.length,4);assert.equal(f.saved[3].attempt.result.value,null);assert.equal(f.saved[3].attempt.result.valueSource,'not-evaluated');assert.equal(f.saved[3].attempt.result.reason,'native-legal-completion');assert.equal(f.game().board.state.turnIndex,58);assert.equal(f.game().board.state.sideToMove,'P1');
});

for(const change of ['account','generation','expiry'])test(`legal completion keeps the existing ${change} admission fence`,async t=>{
 const f=fixture();t.after(()=>f.session.destroy());await f.session.tick();await new Promise(resolve=>setImmediate(resolve));
 if(change==='account')f.changeAccount();if(change==='generation')f.game().computer.generation++;if(change==='expiry')f.setTime(15101);
 f.pending().resolve({result:{status:'ready',reason:'native-legal-completion',action:{type:'end_turn'},value:null,valueSource:'not-evaluated',actions:[]}});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(f.submissions(),0);
});
