import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateAction, physicalStateHash } from '../../game-engine/src/index.ts';
import { selectFastMove } from '../src/fast-select.ts';
import { transition, transitionWithEnding } from '../src/transition.ts';
import { selectMove } from '../src/search.ts';
import { encodeAction } from '../src/representation.ts';
import { computerEffectiveProfile, DECEMBER_17_2026_POLICY_HEAD_COMPUTER_MODEL } from '../../shared-types/src/computer-play.ts';

const evidence = JSON.parse(readFileSync(new URL('./evidence/production-defense-20261229.json', import.meta.url)));

test('search recognizes the retained final Rush as a commander loss before handoff', () => {
  const { state, action, expectedOutcome } = evidence.cutoff;
  const original = structuredClone(state);
  assert.equal(validateAction(state, action).ok, true);
  const next = transitionWithEnding(state, action);
  assert.deepEqual(next.outcome, expectedOutcome);
  assert.equal(next.continuation, null);
  assert.equal(next.sideToMove, 'P2');
  assert.equal(next.turnIndex, 21);
  assert.deepEqual(state, original, 'search does not mutate its parent');
  assert.equal(transition(state, action).outcome.status, 'ongoing', 'retained search replay keeps its original semantics');
});

test('a complete supply defense remains playable and disables the recorded Project', () => {
  let state = structuredClone(evidence.supply.state);
  for (const action of evidence.supply.defense) {
    assert.equal(validateAction(state, action).ok, true);
    state = transitionWithEnding(state, action);
    assert.equal(state.outcome.status, 'ongoing');
    assert.ok(state.pieces.filter(p => p.kind === 'commander').every(p => p.supplied));
  }
  assert.equal(state.sideToMove, 'P1');
  assert.equal(state.continuation, null);
  const threat = validateAction(state, evidence.supply.threat);
  assert.equal(threat.ok, false);
  assert.equal(threat.code, 'RULE_VIOLATION');
  assert.equal(threat.message, 'Inactive piece cannot project');
});

test('prediction identity ignores derived artifact detail but retains rule inputs',()=>{
 const state=evidence.supply.state,without=structuredClone(state);delete without.artifacts;
 assert.equal(physicalStateHash(state),physicalStateHash(without));
 for(const mutate of [s=>s.pieces[0].position.row++,s=>s.pieces[0].supplied=!s.pieces[0].supplied,s=>s.turnIndex++,s=>s.sideToMove='P1',s=>s.outcome={status:'p1_win'}]){
  const changed=structuredClone(state);mutate(changed);assert.notEqual(physicalStateHash(state),physicalStateHash(changed));
 }
});

test('deadline pressure preserves the retained defensive continuation instead of ending the Rush early',async()=>{
 const before=evidence.supply.state,state=transitionWithEnding(before,evidence.supply.defense[0]);
 const result=await selectFastMove({state,seed:107,simulations:8,defensive:true,deadlineMs:performance.now()-1,responseDeadlineMs:performance.now()+400,
  defensiveContinuation:{beforeHash:physicalStateHash(state),originHash:physicalStateHash(before),action:evidence.supply.defense[1]}},()=>{throw Error('no optional inference budget');});
 assert.equal(result.status,'ready');assert.deepEqual(result.action,evidence.supply.defense[1]);
 assert.equal(result.policyMask,false);assert.equal(result.simulations,0);
 let next=transitionWithEnding(state,result.action);next=transitionWithEnding(next,{type:'end_turn'});
 assert.equal(validateAction(next,evidence.supply.threat).ok,false);
});

test('an unproved optional handoff cannot replace a retained verified defense',async()=>{
 const before=evidence.supply.state,state=transitionWithEnding(before,evidence.supply.defense[0]),now=performance.now();
 const result=await selectFastMove({state,seed:107,simulations:8,maxNodes:1,defensive:true,deadlineMs:now+1000,responseDeadlineMs:now+2000,
  defensiveContinuation:{beforeHash:physicalStateHash(state),originHash:physicalStateHash(before),action:evidence.supply.defense[1]}},async()=>({policyLogits:Float32Array.from({length:2801},(_,i)=>i===2800?50:0),value:0}));
 assert.deepEqual(result.action,evidence.supply.defense[1]);
 assert.equal(result.legalCompletion.kind,'retained-defensive-witness');
 assert.equal(result.policyMask,false);
});

test('a newly verified defensive fallback retains its complete continuation despite interrupted inference',async()=>{
 const request={state:evidence.supply.state,seed:107,simulations:8,maxNodes:2048,defensive:true,deadlineMs:performance.now()+15000};
 let calls=0;
 const result=await selectMove(request,async()=>{
  // Tightening the caller's optional deadline during inference exercises the
  // completed-proof / incomplete-model boundary without a wall-clock sleep.
  if(++calls>1)request.deadlineMs=performance.now()-1;
  return {policyLogits:new Float32Array(2801),value:0};
 });
 assert.equal(result.status,'ready');assert.equal(result.policyMask,false);
 assert.equal(result.fallback.selectedActionSafety,'eligible');
 assert.ok(result.defensivePlan?.steps.length>1);
});

for (const profileName of ['babs', 'tau', 'horus']) {
  test(`${profileName} completes a supply defense despite a hostile losing-action prior`, async () => {
    const profile = computerEffectiveProfile(DECEMBER_17_2026_POLICY_HEAD_COMPUTER_MODEL.id, profileName);
    const badIndex = encodeAction(evidence.supply.playedAction);
    const evaluator = async () => ({policyLogits:Float32Array.from({length:2801},(_,i)=>i===badIndex?50:0),value:0});
    let state = structuredClone(evidence.supply.state);
    const deadline = performance.now()+15_000;
    for (let step=0;step<4 && state.sideToMove==='P2' && state.outcome.status==='ongoing';step++) {
      const result = await selectMove({state,seed:107+step,simulations:profile.simulations,
        temperature:profile.temperature,maxValueGap:profile.maxValueGap,maxNodes:2048,
        deadlineMs:deadline,defensive:true},evaluator);
      assert.equal(result.status,'ready');
      assert.equal(validateAction(state,result.action).ok,true);
      if (step===0) {
        assert.equal(result.responseDefense.actions.find(a=>a.index===badIndex).status,'proved-loss');
        assert.equal(result.responseDefense.actions.find(a=>a.index===result.actionIndex).status,'verified-defense');
        assert.ok(result.defensivePlan?.steps.length>1);
        let witnessed=structuredClone(state);
        for(const planned of result.defensivePlan.steps){
          assert.equal(planned.beforeHash,physicalStateHash(witnessed));
          assert.equal(validateAction(witnessed,planned.action).ok,true);
          witnessed=transitionWithEnding(witnessed,planned.action);
        }
        assert.equal(witnessed.sideToMove,'P1');
        assert.equal(validateAction(witnessed,evidence.supply.threat).ok,false);
      }
      state=transitionWithEnding(state,result.action);
      assert.notEqual(state.outcome.status,'p1_win');
    }
    assert.equal(state.sideToMove,'P1');
    assert.equal(state.continuation,null);
    assert.equal(validateAction(state,evidence.supply.threat).ok,false);
  });
}
