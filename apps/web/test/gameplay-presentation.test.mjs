import test from 'node:test';
import assert from 'node:assert/strict';
import { boardGameplayActions } from '../shell/gameplay-presentation.js';
import { playbackTurnIndicator } from '../shell/playback-presentation.js';

test('recovery keeps the board inspectable without action targets or turn guidance', () => {
  const action = {type:'move',actorId:'blue',from:{row:1,col:1},to:{row:2,col:1}};
  const recovering = {
    legalActions:[action],
    gameplayMutationsBlocked:true,
    recovering:true,
    syncStatus:'confirming',
    confirmationOverdue:true,
    inHistoryMode:false,
  };
  assert.deepEqual(boardGameplayActions(recovering), []);
  assert.deepEqual(playbackTurnIndicator(recovering, {sideToMove:'P2'}, {identityId:'blue'}), {
    text:'Confirming your move',
    side:null,
  });
  assert.deepEqual(boardGameplayActions({...recovering,gameplayMutationsBlocked:false,recovering:false}), [action]);
});
