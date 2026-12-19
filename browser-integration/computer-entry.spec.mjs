import { test, expect } from '@playwright/test';
import {waitForOverlayEntry} from '../e2e/support/overlay-motion.mjs';

test.beforeEach(async ({ page }) => {
  await page.goto('/browser-integration/support/computer-entry.html');
  await page.waitForFunction(() => window.fixtureReady);
});

test('preparation preserves usable controls and stable loading until real readiness', async ({ page }) => {
  await page.clock.install({ time: Date.now() });
  await page.clock.pauseAt(Date.now() + 1);
  await page.locator('#open').click();
  const start = page.getByRole('button', { name: 'Start game', exact: true });
  const status = page.getByRole('status');
  await expect(start).toBeDisabled();
  await expect(page.getByRole('radio', { name: 'Blue', exact: true })).toBeEnabled();
  await page.getByRole('radio', { name: 'Blue', exact: true }).check();
  await page.evaluate(() => window.requests[0].progress({ phase: 'fetching-model', received: 50, total: 100 }));
  await page.clock.runFor(200);
  await expect(status.locator('.loading-pieces')).toBeVisible();
  await page.clock.runFor(4799);
  await expect(status).not.toContainText('bytes');
  await page.clock.runFor(1);
  await expect(status).toContainText('50 of 100 bytes');
  await expect(start).toHaveText('Start game');
  await page.evaluate(() => window.requests[0].resolve());
  await expect(start).toBeEnabled();
  await expect(status).toContainText('Ready to play');
  await expect(status.locator('.loading-pieces')).toHaveCount(0);
  await start.click();
  expect(await page.evaluate(() => window.created)).toEqual([{ opponent: 'babs', modelId: 'trained-20261217-0128', side: 'p2' }]);
});

test('preparation failure, retry and dismissal never create or enable a stale game', async ({ page }) => {
  await page.locator('#open').click();
  await page.evaluate(() => window.requests[0].reject(Error('model-checksum')));
  await expect(page.getByRole('button', { name: 'Start game', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(await page.evaluate(() => window.created)).toEqual([]);
  await page.locator('#open').click();
  await page.evaluate(() => window.requests[1].resolve());
  await expect(page.getByRole('button', { name: 'Start game', exact: true })).toBeDisabled();
  await page.getByRole('group', { name: 'Opponent', exact: true }).getByRole('radio', { name: 'Friend', exact: true }).check();
  await expect(page.getByRole('button', { name: 'Start game', exact: true })).toBeEnabled();
  await page.evaluate(() => window.requests[2].resolve());
  await page.getByRole('button', { name: 'Start game', exact: true }).click();
  expect(await page.evaluate(() => window.created)).toEqual([{ opponent: 'friend', side: 'p1' }]);
  expect(await page.evaluate(() => window.cancelled)).toBeGreaterThanOrEqual(2);
});

for (const width of [320, 390]) test(`computer action icons preserve labels and usable targets at ${width}px`, async ({page}, info) => {
 await page.setViewportSize({width,height:844});
 await page.emulateMedia({reducedMotion:'reduce'});
 const cases = [
  ['recovery', ['Retry','Play this turn','Play both sides','Create new game here','Exit']],
  ['paused', ['Resume','Single step','Play this turn','Play both sides']],
  ['thinking', ['Interrupt']],
  ['other-device', []],
  ['stalled', ['Resume here']],
  ['watching', ['Pause']],
  ['upgrade', ['Update opponent','Keep current']],
 ];
 for (const scale of [100,200]) for (const [mode,labels] of cases) {
  await page.evaluate(async ({mode,scale}) => {
   const {renderComputerProgress}=await import('/apps/web/shell/computer-view.js');
   const {createComputerControl,OCTOBER_2026_COMPUTER_MODEL}=await import('/apps/web/generated/packages/shared-types/src/computer-play.js');
   const computer=createComputerControl('owner',{p1:'babs',p2:mode==='paused'||mode==='watching'?'tau':null});
   computer.paused=mode==='paused';
   if(mode==='upgrade')computer.modelId=OCTOBER_2026_COMPUTER_MODEL.id;
   const status=mode==='thinking'?{phase:'checking',elapsedMs:60000}:mode==='other-device'?{phase:'other-device',phaseElapsedMs:60000}:mode==='stalled'?{phase:'idle',activity:{showRecoveryNotice:true}}:{phase:mode==='watching'||mode==='upgrade'?'idle':mode};
   document.documentElement.style.fontSize=`${scale}%`;
   document.querySelector('main').innerHTML=renderComputerProgress({id:'icon-proof',computer,computerTurn:'babs',canControlComputer:true},status);
  }, {mode,scale});
  const region=page.getByRole('region',{name:'Babs play status',exact:true});
  if(!labels.length){await expect(region).toHaveCount(0);continue;}
  await expect(region.getByRole('button')).toHaveCount(labels.length-(mode==='recovery'?1:0));
  for(const label of labels){
   const control=region.getByRole(label==='Exit'?'link':'button',{name:label,exact:true});
   await control.scrollIntoViewIfNeeded();
   await expect(control.locator('svg')).toHaveAttribute('aria-hidden','true');
   await expect(control.locator('svg path')).toHaveAttribute('d',/.+/);
   const bounds=await control.boundingBox();
   // Firefox serializes a 44px border box as 43.999996px at some positions.
   // Keep the actual target requirement, discarding only sub-millipixel noise.
   expect(Number(bounds.width.toFixed(3))).toBeGreaterThanOrEqual(44);expect(Number(bounds.height.toFixed(3))).toBeGreaterThanOrEqual(44);
   expect(bounds.x).toBeGreaterThanOrEqual(0);expect(bounds.x+bounds.width).toBeLessThanOrEqual(width);
   expect(await control.evaluate(element=>{const b=element.getBoundingClientRect();return document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)?.closest('button,a')===element;})).toBe(true);
  }
  if(mode==='recovery'&&scale===200)await page.screenshot({path:info.outputPath('computer-recovery-icons-enlarged.png'),fullPage:true});
 }
});

for(const width of [320,390])test(`native opponent cards preserve keyboard choice and focus through preparation at ${width}px`,async({page},info)=>{
 await page.setViewportSize({width,height:844});await page.locator('#open').click();
 const dialog=page.getByRole('dialog',{name:'Play again',exact:true});
 await waitForOverlayEntry(dialog);
 const group=dialog.getByRole('group',{name:'Opponent',exact:true}),radios=group.getByRole('radio');
 await expect(radios).toHaveCount(5);
 await expect(dialog.locator('[data-computer-model-choice]')).toHaveCount(0);
 await expect(dialog.getByRole('radio')).toHaveCount(7);
 for(const name of ['Babs','Tau','Horus'])await expect(group.getByRole('radio',{name,exact:true})).toBeVisible();
 expect(await page.evaluate(()=>window.requests.at(-1).modelId)).toBe('trained-20261217-0128');
 await expect.poll(()=>group.locator('img').evaluateAll(images=>images.every(image=>image.complete&&image.naturalWidth>0))).toBe(true);await expect(dialog.getByRole('group',{name:'Your side',exact:true}).getByRole('radio')).toHaveCount(2);
 const babs=group.getByRole('radio',{name:'Babs',exact:true}),tau=group.getByRole('radio',{name:'Tau',exact:true});
 await expect(babs).toBeChecked();await babs.focus();await page.keyboard.press('ArrowRight');
 await expect(tau).toBeChecked();await expect(tau).toBeFocused();
 await page.evaluate(()=>{window.focusedOpponent=document.activeElement;window.requests.at(-1).progress({phase:'fetching-model',received:10,total:100});});
 await expect(tau).toBeFocused();expect(await tau.evaluate(el=>el===window.focusedOpponent)).toBe(true);
 for(const radio of await radios.all()){
  const rect=await radio.evaluate(el=>el.closest('label').getBoundingClientRect().toJSON());
  expect(rect.width).toBeGreaterThanOrEqual(44);expect(rect.height).toBeGreaterThanOrEqual(44);
  expect(rect.left).toBeGreaterThanOrEqual(0);expect(rect.right).toBeLessThanOrEqual(width);
 }
 await group.getByRole('radio',{name:'Friend',exact:true}).check();
 await expect(dialog.getByRole('button',{name:'Start game',exact:true})).toBeEnabled();
 await expect(tau).not.toBeChecked();await expect(group.getByRole('radio',{name:'Friend',exact:true})).toBeChecked();
 // Flush the layout/ResizeObserver delivery before awaiting the resulting
 // height animation; immediately querying animations can precede its creation.
 await dialog.evaluate(async()=>{await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);});
 await expect.poll(()=>dialog.evaluate(element=>{
  const bounds=element.getBoundingClientRect();
  return !element.getAnimations().some(animation=>(animation.playState==='running'||animation.pending)&&Number.isFinite(animation.effect?.getComputedTiming().endTime)) && [...element.querySelectorAll('[data-rematch-start],[data-modal-close]')].every(button=>button.getBoundingClientRect().bottom<=bounds.bottom);
 })).toBe(true);
 for(const label of ['Start game','Cancel']){const action=dialog.getByRole('button',{name:label,exact:true});await expect(action.locator('svg')).toHaveAttribute('aria-hidden','true');await expect(action.locator('svg path')).toHaveAttribute('d',/.+/);}
 const startRect=await dialog.getByRole('button',{name:'Start game',exact:true}).boundingBox(),cancelRect=await dialog.getByRole('button',{name:'Cancel',exact:true}).boundingBox();
 const dialogRect=await dialog.boundingBox();
 expect(startRect.y+startRect.height).toBeLessThanOrEqual(dialogRect.y+dialogRect.height);expect(cancelRect.y+cancelRect.height).toBeLessThanOrEqual(dialogRect.y+dialogRect.height);
 await page.screenshot({path:info.outputPath(`opponent-cards-${width}.png`)});
 await dialog.getByRole('button',{name:'Start game',exact:true}).click();
 expect(await page.evaluate(()=>window.created)).toEqual([{opponent:'friend',side:'p1'}]);
});

test('starting a card choice disables every opponent and side until cancellation',async({page})=>{
 await page.locator('#open').click();
 const dialog=page.getByRole('dialog',{name:'Play again',exact:true});
 await dialog.getByRole('group',{name:'Opponent',exact:true}).getByRole('radio',{name:'Play both sides',exact:true}).check();
 await page.evaluate(()=>{window.startDelay=new Promise(resolve=>window.releaseStart=resolve);});
 await dialog.getByRole('button',{name:'Start game',exact:true}).click();
 for(const radio of await dialog.getByRole('radio').all())await expect(radio).toBeDisabled();
 await dialog.getByRole('button',{name:'Cancel',exact:true}).click();
 await page.locator('#open').click();
 await page.evaluate(()=>window.releaseStart());
 await expect(dialog).toBeVisible();await expect(dialog.getByRole('group',{name:'Opponent',exact:true}).getByRole('radio',{name:'Babs',exact:true})).toBeChecked();
 expect(await page.evaluate(()=>window.created)).toEqual([{opponent:'self',side:'p1'}]);
});

import rushResponse from '../packages/computer-player/tests/fixtures/closable-rush-response.json' with {type:'json'};
import {createInitialGame,applyServerAction,applyAcceptedAutomaticEnding} from '../packages/api-handler/src/shell-live-core.ts';
import {deterministicStateHash,validateAction} from '../packages/game-engine/src/index.ts';
import {getTurnOwnerSideForState} from '../packages/shared-types/src/shell-live-turn.js';
import {CURRENT_COMPUTER_MODEL,createComputerControl,changeComputerControl,computerCommandError} from '../packages/shared-types/src/computer-play.ts';

test('actual Chromium worker completes a prepared Rush within remaining response budget without a model estimate',async({page,browserName})=>{
 test.skip(browserName!=='chromium','This affected real-worker proof is scoped to desktop Chromium.');
 const game=createInitialGame({gameId:'browser-rush-close',identityId:'owner',selfPlayMode:true});
 game.board.state=structuredClone(rushResponse.beforeState);game.gameplayRevision=3;
 game.moves=rushResponse.acceptedPrefix.map((row,index)=>({moveId:`retained-${index}`,index,displayMoveNumber:index+1,turnIndex:57,turnMoveIndex:index,actorSide:'P2',action:structuredClone(row.action),snapshot:structuredClone(index<2?row.afterState:rushResponse.beforeState),destroyedPieces:[]}));
 game.turns=[{index:57,startedAt:game.createdAt,endedAt:null,playerSeat:'Player 2',status:'active',moveIndexes:[0,1,2],lastMoveAt:null}];
 const initialControl=createComputerControl('owner',{p1:null,p2:'babs'});
 game.computer=changeComputerControl(initialControl,{ownerId:'owner',authContextId:'browser-session',deviceId:'browser-device',generation:initialControl.generation,action:'acquire',turnIndex:57,now:Date.now()});
 const prefix=structuredClone(game.moves.map(move=>move.action)),saved=[];
 await page.exposeFunction('acceptNativeRushClose',payload=>{
  expect(payload.state).toEqual(rushResponse.beforeState);expect(payload.action).toEqual({type:'end_turn'});
  expect(payload.attempt.outcome).toBe('ready');expect(payload.attempt.result.value).toBeNull();expect(payload.attempt.result.valueSource).toBe('not-evaluated');
  expect(payload.attempt.fingerprint).toBe('48372da3cd52e6c71b4180ddb0747fd304827149b397e4c70ac7c656cb06cea3');
  expect(computerCommandError(game.computer,{ownerId:'owner',authContextId:'browser-session',side:'P2',turnIndex:57,proof:payload.attempt.proof,now:Date.now()})).toBeNull();
  saved.push(JSON.parse(JSON.stringify(payload.attempt)));
  expect(validateAction(game.board.state,payload.action).ok).toBe(true);
  const before=structuredClone(game.board.state),owner=getTurnOwnerSideForState(before),result=applyServerAction(game,payload.action,undefined,'browser-close-command');
  expect(result.ok).toBe(true);
  applyAcceptedAutomaticEnding(game,payload.action,result,{clientCommandId:'browser-close-command',eventSeq:1,gameplayRevision:4,actorSide:before.sideToMove,turnOwnerSide:owner,turnIndex:before.turnIndex});
  expect(game.moves.slice(0,3).map(move=>move.action)).toEqual(prefix);
  return {accepted:true,state:game.board.state,afterHash:deterministicStateHash(game.board.state)};
 });
 const observed=await page.evaluate(async({data,model,control})=>{
  const {ComputerRuntime}=await import('/apps/web/shell/computer-runtime.js');
  const {createComputerResponseClock}=await import('/apps/web/shell/computer-response-clock.js');
  const {deterministicStateHash}=await import('/apps/web/generated/packages/game-engine/src/hash.js');
  const runtime=new ComputerRuntime({fetchImpl:(url,options)=>{const target=new URL(String(url),location.href);return fetch('/apps/web'+target.pathname,options);}});
  try{
   await runtime.prepare(model.id); // Cold preparation is outside this warm-response proof.
   let elapsed=100;const clock=createComputerResponseClock({clock:()=>elapsed});
   const context={game:{id:'browser-rush-close',computer:control,board:{state:data.initialState}},transport:{},accountGeneration:1,visible:true,authenticated:true};
   const initial=clock.forState(context,data.initialState);let state=data.initialState;
   for(let i=0;i<3;i++){const next=i<2?data.acceptedPrefix[i].afterState:data.beforeState;clock.accepted(context,state,next);state=next;context.game.board.state=state;}
   elapsed=14600;const budget=clock.forState(context,state);
   if(budget.deadline!==initial.deadline||budget.localIndex!==3||budget.remainingMilliseconds!==500)throw Error('Shared response clock changed');
   const started=performance.now(),deadline=started+budget.remainingMilliseconds;
   const response=await runtime.compute({gameId:context.game.id,gameplayRevision:3,state,modelId:model.id,profile:'babs',seed:107,controlGeneration:control.generation,responseBudget:{remainingMilliseconds:budget.remainingMilliseconds,localIndex:budget.localIndex}});
   if(performance.now()>=deadline)throw Error('Late worker result');
   const attempt={proof:{deviceId:'browser-device',generation:control.generation,modelId:model.id,profile:'babs',profileVersion:'experimental-v1',seed:107,attemptId:'browser-close-attempt'},gameId:context.game.id,gameplayRevision:3,fingerprint:deterministicStateHash(state),outcome:response.result.status,result:response.result};
   const native=await window.acceptNativeRushClose({state,action:response.result.action,attempt});
   if(performance.now()>=deadline)throw Error('Late native bridge completion');
   clock.accepted(context,state,native.state);
   return {result:response.result,nativeState:native.state,nativeHash:native.afterHash,originalDeadline:initial.deadline,budget,elapsedMs:performance.now()-started};
  }finally{runtime.cancel('browser-rush-proof-complete');}
 },{data:rushResponse,model:CURRENT_COMPUTER_MODEL,control:game.computer});
 expect(observed.originalDeadline).toBe(15100);expect(observed.budget.localIndex).toBe(3);expect(observed.result.reason).toBe('native-legal-completion');
 expect(observed.result.value).toBeNull();expect(observed.result.valueSource).toBe('not-evaluated');expect(observed.result.inferenceCalls).toBe(0);expect(observed.result.simulations).toBe(0);expect(observed.result.actions).toEqual([]);
 expect(observed.nativeHash).toBe('d17e7401d81cab65a34e29ab46d89e710ed89af7da258965b9e402503a4e2501');expect(observed.nativeState.sideToMove).toBe('P1');expect(observed.nativeState.turnIndex).toBe(58);expect(observed.nativeState.outcome).toEqual({status:'ongoing'});
 const physical=state=>{const value=structuredClone(state);delete value.artifacts;return value;};
 expect(physical(observed.result.nextState)).toEqual(physical(observed.nativeState));expect(saved).toHaveLength(1);expect(saved[0].result.value).toBeNull();
 // The native API algorithm and real worker are exercised. Durable HTTP/journal
 // latency is separate from this local bridge and the controlled clock history.
});

test('actual Chromium worker uses the selected head Tau128 profile and rejects a Tau32 request for that alias',async({page,browserName})=>{
 test.skip(browserName!=='chromium','Affected actual-worker compute wiring is desktop Chromium.');
 await page.goto('/');
 const observed=await page.evaluate(async()=>{
  const {ComputerRuntime}=await import('/apps/web/shell/computer-runtime.js');
  const {CURRENT_COMPUTER_MODEL}=await import('/apps/web/generated/packages/shared-types/src/computer-play.js');
  const {createInitialState,resolveToStability}=await import('/apps/web/generated/packages/game-engine/src/index.js');
  const runtime=new ComputerRuntime({fetchImpl:(url,options)=>{const target=new URL(String(url),location.href);return fetch('/apps/web'+target.pathname,options);}});
  try{
   await runtime.prepare(CURRENT_COMPUTER_MODEL.id);
   const request={gameId:'head-tau-wiring',gameplayRevision:1,state:resolveToStability(createInitialState()),modelId:CURRENT_COMPUTER_MODEL.id,profile:'tau',seed:2026121741,controlGeneration:0,responseBudget:{remainingMilliseconds:15000,localIndex:0}};
   const response=await runtime.compute(request);let tampered=false;
   const original=runtime.worker.postMessage.bind(runtime.worker);runtime.worker.postMessage=message=>{if(message.type==='compute'){message.profile={...message.profile,simulations:32};tampered=true;}return original(message);};
   let rejected=null;try{await runtime.compute(request);}catch(error){rejected=error.message;}
   runtime.cancel('head-wrong-effort-proof-complete');
   const omitted=new ComputerRuntime({fetchImpl:(url,options)=>{const target=new URL(String(url),location.href);return fetch('/apps/web'+target.pathname,options);}});let omittedRejected=null,analysisResult=null;
   try{
    await omitted.prepare(CURRENT_COMPUTER_MODEL.id);const send=omitted.worker.postMessage.bind(omitted.worker);
    omitted.worker.postMessage=message=>{if(message.type==='compute'){delete message.searchPolicy;message.profile={...message.profile,simulations:32};}return send(message);};
    try{await omitted.compute(request);}catch(error){omittedRejected=error.message;}
   }finally{omitted.cancel('head-omitted-policy-proof-complete');}
   const analysisRuntime=new ComputerRuntime({fetchImpl:(url,options)=>{const target=new URL(String(url),location.href);return fetch('/apps/web'+target.pathname,options);}});
   try{await analysisRuntime.prepare(CURRENT_COMPUTER_MODEL.id);analysisResult=(await analysisRuntime.compute({...request,analysis:true})).result;}finally{analysisRuntime.cancel('head-analysis-proof-complete');}
   return{model:CURRENT_COMPUTER_MODEL,result:response.result,tampered,rejected,omittedRejected,analysisResult};
  }finally{runtime.cancel('head-tau-wiring-complete');}
 });
 expect(observed.model.id).toBe('trained-20261217-0128');expect(observed.model.sha256).toBe('8262960156619d68f24517a3671440eb7101681c7a679060a03c1f2d5da8d211');
 expect(observed.result.status).toBe('ready');expect(observed.result.simulations).toBe(128);expect(observed.result.inferenceCalls).toBeGreaterThan(0);
 expect(observed.result.effectiveProfile).toEqual({key:'tau',simulations:128,temperature:.5,maxValueGap:.05});expect(observed.tampered).toBe(true);expect(observed.rejected).toBe('Effective profile mismatch');expect(observed.omittedRejected).toBe('Response policy required');
 expect(observed.analysisResult.status).toBe('ready');expect(observed.analysisResult.effectiveProfile).toEqual({key:'horus',simulations:128,temperature:0,maxValueGap:0});
});
