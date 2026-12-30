import test from 'node:test';
import assert from 'node:assert/strict';
import { proveResponseDefense, responseDefenseStatus } from '../src/response-defense.ts';
import { TacticalInterrupted } from '../src/tactics.ts';

const rules = {
  terminal: n => n.value,
  controller: n => n.controller,
  turnIndex: n => n.turn,
  endingUnknown: n => Boolean(n.unknown),
  children: n => n.children ?? [],
};

for (const defender of ['P1', 'P2']) {
  const opponent = defender === 'P1' ? 'P2' : 'P1';
  const losingValue = defender === 'P1' ? -1 : 1;
  const scope = {version:'full-response-v1', defender, turnBoundary:10};
  const safe = {controller:opponent, turn:10};
  const loss = {controller:opponent, turn:9, value:losingValue};
  const prove = node => responseDefenseStatus(proveResponseDefense(node, scope, rules), defender);

  test(`${defender}: a defender-controlled escape defeats a single losing Retreat path`, () => {
    const retreat = {controller:defender, turn:9, children:[loss,safe]};
    assert.equal(prove({controller:opponent,turn:9,children:[retreat]}), 'verified-defense');
  });

  test(`${defender}: a complete several-action opposing response can prove a loss`, () => {
    let reply = loss;
    for (let i=0;i<6;i++) reply={controller:opponent,turn:9,children:[reply]};
    assert.equal(prove(reply), 'proved-loss');
  });

  test(`${defender}: same-controller moves need completion, not automatic eligibility`, () => {
    assert.equal(prove({controller:defender,turn:8,children:[loss]}), 'proved-loss');
    assert.equal(prove({controller:defender,turn:8,children:[loss,safe]}), 'verified-defense');
  });

  test(`${defender}: unfinished opposing coverage and unknown native endings stay unknown`, () => {
    const interrupted = {...rules, children:function*(n){yield safe;throw new TacticalInterrupted();}};
    const result = proveResponseDefense({controller:opponent,turn:9},scope,interrupted);
    assert.equal(responseDefenseStatus(result,defender),'unknown');
    assert.equal(prove({...safe,unknown:true}),'unknown');
  });
}
