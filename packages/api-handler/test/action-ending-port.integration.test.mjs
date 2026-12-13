import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {createInitialGame,applyServerAction,applyAcceptedAutomaticEnding} from '../src/shell-live-core.ts';
import {getTurnOwnerSideForState} from '../../shared-types/src/shell-live-turn.js';
const f=JSON.parse(readFileSync(new URL('../../computer-player/tests/fixtures/physical-singleton-terminal-follow.json',import.meta.url)));
const physics=s=>{const out=structuredClone(s);delete out.artifacts;return out;};
test('shared prediction does not acquire durable provenance: accepted Follow keeps actual API command, actor and removals',()=>{
 const before=structuredClone(f.beforeState),game=createInitialGame({gameId:'ending-port',identityId:'owner',selfPlayMode:true}),owner=getTurnOwnerSideForState(before);
 game.board.state=before;game.turns=[{index:before.turnIndex,startedAt:game.createdAt,endedAt:null,playerSeat:owner==='P1'?'Player 1':'Player 2',status:'active',moveIndexes:[0],lastMoveAt:game.createdAt}];
 game.moves=[{moveId:'prior-accepted-prefix',index:0,turnIndex:before.turnIndex,turnMoveIndex:0,displayMoveNumber:1,actorSide:owner,at:game.createdAt,notation:'Prefix',action:{type:'pass'},selectionSnapshot:structuredClone(before),snapshot:structuredClone(before),destroyedPieces:[]}];
 const commandId='v2:actual-follow-command',result=applyServerAction(game,f.expectedAction,undefined,commandId);assert.equal(result.ok,true);assert.equal(game.board.state.outcome.status,'ongoing');
 const record=applyAcceptedAutomaticEnding(game,f.expectedAction,result,{clientCommandId:commandId,eventSeq:7,gameplayRevision:1,actorSide:before.sideToMove,turnOwnerSide:owner,turnIndex:before.turnIndex,actorKind:'computer',actorIdentityId:'owner'});
 assert.deepEqual(record.result,{status:'p1_win',reason:'p2_commander_destroyed'});assert.deepEqual(record.cause,{kind:'relevant-continuation-finality'});assert.deepEqual(physics(game.board.state),physics(f.expectedAfterState));assert.equal(record.decisive.decisionId,result.move.moveId);assert.deepEqual(record.decisive.action,f.expectedAction);assert.equal(record.decisive.actorSide,'P1');assert.equal(record.commit.clientCommandId,commandId);assert.equal(record.commit.eventSeq,7);assert.deepEqual(record.removals,[],'Follow finality must not invent a new removal for the already absent commander');assert.equal(game.turns[0].status,'complete');
});
