import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {createHash} from 'node:crypto';
import {CURRENT_COMPUTER_MODEL,CANDIDATE_A_COMPUTER_MODEL,COMPUTER_MODEL_CHOICES,COMPUTER_MODELS,COMPUTER_PROFILES,createComputerControl,computerModelForCreation,computerModelUpgradeAvailable,computerModelSearchPolicy} from '../generated/packages/shared-types/src/computer-play.js';
import {createOpponentStoryDialog} from '../shell/opponent-stories.js';
import {createRematchDialog} from '../shell/game-result.js';
import {renderComputerPlayerCard} from '../shell/computer-player-card.js';
import {computerModelChoiceLabel,renderComputerModelChoice,selectableComputerModel} from '../shell/computer-model-choice.js';
const incumbent=CURRENT_COMPUTER_MODEL.id,candidate=CANDIDATE_A_COMPUTER_MODEL.id;
test('new play offers one frozen model while retained games keep their model identities',()=>{
 assert.equal(computerModelChoiceLabel(candidate),'Candidate A · Experimental');
 for(const id of [incumbent,'initial-1554','unknown',undefined]) assert.equal(computerModelChoiceLabel(id),null);
 assert.equal(selectableComputerModel(incumbent),true);
 assert.equal(renderComputerModelChoice(),'');
 for(const id of ['initial-1554','trained-20261029-1086','candidate-a-20261120-2323','candidate-b-20261124-1230','candidate-c-20261124-2626']){
  assert.equal(selectableComputerModel(id),false);
  assert.ok(COMPUTER_MODELS[id]);
  assert.equal(computerModelSearchPolicy(id),null);
  assert.equal(createComputerControl('owner',{p1:null,p2:'tau'},id).modelId,id);
  assert.equal(computerModelUpgradeAvailable(id),true);
 }
 assert.equal(COMPUTER_MODELS['trained-20261212-0064'],undefined);
 assert.equal(selectableComputerModel('trained-20261212-0064'),false);
 assert.equal(computerModelUpgradeAvailable('trained-20261212-0064'),false);
 assert.equal(computerModelForCreation('trained-20261212-0064'),null);
 assert.equal(computerModelSearchPolicy('trained-20261212-0064'),null);
 assert.throws(()=>createComputerControl('owner',{p1:null,p2:'tau'},'trained-20261212-0064'),/invalid_computer_model/);
 assert.equal(selectableComputerModel('unknown'),false);
 assert.equal(computerModelUpgradeAvailable(incumbent),false);
 assert.equal(computerModelUpgradeAvailable('unknown'),false);
 assert.equal(computerModelForCreation(undefined).id,'initial-1554');
 assert.deepEqual(Object.values(COMPUTER_PROFILES).map(p=>p.simulations),[8,32,128]);
 assert.equal(computerModelSearchPolicy(CURRENT_COMPUTER_MODEL.id),'fast500-v1');
 assert.equal(selectableComputerModel('trained-20261213-0064'),false);
 assert.equal(computerModelSearchPolicy('trained-20261213-0064'),'fast500-v1');
 assert.equal(createComputerControl('owner',{p1:null,p2:'tau'},'trained-20261213-0064').modelId,'trained-20261213-0064');
 assert.equal(computerModelUpgradeAvailable('trained-20261213-0064'),true);
 for(const id of ['trained-20261213-0064','trained-20261216-0064','trained-20261217-2626']){assert.equal(selectableComputerModel(id),false);assert.equal(computerModelSearchPolicy(id),'fast500-v1');assert.equal(createComputerControl('owner',{p1:null,p2:'tau'},id).modelId,id);}
 assert.equal(computerModelSearchPolicy('unknown'),null);
});
test('the current existing-model package contains the exact frozen inference weights',()=>{
 assert.equal(CURRENT_COMPUTER_MODEL.id,'trained-20261217-0128');
 const modelAssets=new Map([['/computer/models/trained-20261217-0128.onnx',readFileSync(new URL('../computer/models/trained-20261217-0128.onnx',import.meta.url))]]);
 const bytes=modelAssets.get(CURRENT_COMPUTER_MODEL.url);assert.ok(bytes,'Current descriptor URL must have an exact asset fixture');
 const hash=createHash('sha256').update(bytes).digest('hex');
 assert.equal(hash,'8262960156619d68f24517a3671440eb7101681c7a679060a03c1f2d5da8d211');
 assert.equal(hash,CURRENT_COMPUTER_MODEL.sha256);assert.equal(bytes.length,CURRENT_COMPUTER_MODEL.bytes);
});
function fixture(){
 let markup='';const handlers={},nodes={'[data-story-play]':{dataset:{},setAttribute(){}},'[data-story-readiness]':{dataset:{}},'[data-story-retry]':{},'[data-rematch-start]':{dataset:{},setAttribute(){}},'[role=status]':{dataset:{}},'[data-rematch-retry]':{},'[name=rematch-opponent]:checked':{value:'babs'},'[name=rematch-side]:checked':{value:'p2'}};
 const element={open:false,dataset:{},querySelector:selector=>nodes[selector]??null,querySelectorAll:()=>[],addEventListener:(event,fn)=>handlers[event]=fn};
 const document=new EventTarget();document.querySelector=()=>null;
 const createModal=({onClose})=>({element,open(html){markup=html;element.open=true;},close(){element.open=false;onClose('dismiss');},destroy(){element.open=false;onClose('dismiss');}});
 return{handlers,nodes,element,document,createModal,markup:()=>markup,change(){handlers.change({target:{value:candidate,matches:()=>true}});},click(selector){return handlers.click({target:{closest:match=>match===selector?{}:null}});}};
}
test('entry waits for the current model and ignores retired comparison selection',async()=>{
 const f=fixture(),changes=[],starts=[];let ready=null;
 const dialog=createOpponentStoryDialog({...f,getReadiness:(_opponent,id)=>({state:id===ready?'ready':'preparing'}),onModelChange:(opponent,id)=>changes.push({opponent,id}),onPlay:intent=>{starts.push(intent);return{state:'started'};}});
 try{
  dialog.open('babs');assert.equal(dialog.modelId(),incumbent);assert.equal(f.nodes['[data-story-play]'].disabled,true);
  assert.doesNotMatch(f.markup(),/data-computer-model-choice|Opponent version|Candidate versions/);
  f.change();assert.deepEqual(changes,[]);assert.equal(dialog.modelId(),incumbent);
  ready=incumbent;dialog.refresh();assert.equal(f.nodes['[data-story-play]'].disabled,false);
  await f.click('[data-story-play]');assert.deepEqual(starts,[{opponent:'babs',side:'p1',modelId:incumbent}]);
  dialog.open('tau');assert.equal(dialog.modelId(),incumbent,'fresh entry keeps the current default');
 }finally{dialog.destroy();}
});
for(const title of ['Play again','Create a new game here'])test(`${title} uses the current model for a new game and ignores retired comparison input`,async()=>{
 const f=fixture(),changes=[],starts=[];
 const dialog=createRematchDialog({...f,title,getReadiness:()=>({state:'ready'}),onOpponentChange:(opponent,id)=>changes.push({opponent,id}),onStart:intent=>starts.push(intent)});
 dialog.open({opponent:'babs',rematchSide:'p2',modelId:candidate});assert.equal(dialog.modelId(),incumbent);f.change();assert.equal(dialog.modelId(),incumbent);
 assert.doesNotMatch(f.markup(),/data-computer-model-choice|Opponent version|Candidate versions/);
 await f.click('[data-rematch-start]');assert.deepEqual(starts,[{opponent:'babs',side:'p2',modelId:incumbent}]);assert.deepEqual(changes.at(-1),{opponent:'babs',id:incumbent});
 dialog.open({opponent:'babs',rematchSide:'p2'});assert.equal(dialog.modelId(),incumbent);
});
for(const choice of COMPUTER_MODEL_CHOICES.filter(choice=>choice.id!==incumbent))test(`${choice.label} is visible without renaming the computer player or labelling it stronger`,()=>{
 const html=renderComputerPlayerCard({computerProfile:'tau'},{gameId:'candidate',side:'P2',modelId:choice.id});
 assert.ok(html.includes(`${choice.label} · Experimental`));assert.match(html,/>Tau</);assert.doesNotMatch(html,/stronger|improved|promoted/i);
 assert.doesNotMatch(renderComputerPlayerCard({computerProfile:'tau'},{gameId:'incumbent',side:'P2',modelId:incumbent}),/Candidate A/);
});
