import {test,expect} from '@playwright/test';
import {DEFENSIVE_2026_COMPUTER_MODEL} from '../../packages/shared-types/src/computer-play.ts';
import {STORAGE_GENERATION_HEADER} from '../../packages/shared-types/src/storage-policy.js';
import {waitForLegacyIdentity} from '../support/app.mjs';
import {readProjectedGame,waitForComputerDecision} from '../support/computer-projection.mjs';

test('explicit defensive package accepts a real computer turn and retains its identity and history on reload',async({page})=>{
 await page.goto('/');await waitForLegacyIdentity(page);
 const game=await page.evaluate(async({modelId,header})=>{
  const bootstrap=await fetch('/api/shell/bootstrap');if(!bootstrap.ok)throw Error(`Bootstrap: ${bootstrap.status}`);
  const generation=bootstrap.headers.get(header),identityId=localStorage.getItem('righelt.identity.id.v1');
  const response=await fetch('/api/shell/games',{method:'POST',headers:{'Content-Type':'application/json',...(generation?{[header]:generation}:{})},body:JSON.stringify({identityId,protocolVersion:2,creatorSide:'p2',computer:{p1:'babs',p2:null},computerModelId:modelId})});
  if(!response.ok)throw Error(`Defensive fixture creation: ${response.status}`);
  return (await response.json()).game;
 },{modelId:DEFENSIVE_2026_COMPUTER_MODEL.id,header:STORAGE_GENERATION_HEADER});
 expect(game.computer.modelId).toBe('defense-20261229-0128');
 await page.goto(`/#/game/${game.id}`);
 await waitForComputerDecision(page,game.id,'babs',{guest:true,modelId:game.computer.modelId});
 const projected=()=>page.evaluate(readProjectedGame,{id:game.id,guest:true});
 await expect.poll(async()=>(await projected()).board.state.sideToMove,{timeout:30000}).toBe('P2');
 const accepted=await projected();expect(accepted.moves.length).toBeGreaterThan(0);
 expect(accepted.moves.every(move=>move.computerProof?.modelId===game.computer.modelId)).toBe(true);
 const actions=accepted.moves.map(move=>move.action);
 await page.reload();await expect(page.getByTestId('game-shell')).toHaveAttribute('data-game-id',game.id);
 const reloaded=await projected();expect(reloaded.computer.modelId).toBe(game.computer.modelId);
 expect(reloaded.moves.map(move=>move.action)).toEqual(actions);
 expect(reloaded.board.state).toEqual(accepted.board.state);
});
