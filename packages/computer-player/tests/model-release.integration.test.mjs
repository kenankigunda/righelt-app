import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {CURRENT_COMPUTER_MODEL,DECEMBER_13_2026_COMPUTER_MODEL,OCTOBER_2026_COMPUTER_MODEL,COMPUTER_MODELS,computerModelSearchPolicy,computerModelForCreation,computerModelForUpgrade,createComputerControl,changeComputerControl} from '../../shared-types/src/computer-play.ts';

test('published models retain exact assets and cached creation retains its original default',async()=>{
 assert.equal(CURRENT_COMPUTER_MODEL.id,'trained-20261213-0064');
 assert.equal(CURRENT_COMPUTER_MODEL.sha256,'fd388d4adde59542f365a687aa6df65f0fee62b4f5279c426eff3caa6ecb068e');
 assert.equal(CURRENT_COMPUTER_MODEL.checkpoint,'ee30bde54a0ac10b134bc6815157734daac112e82c6a5638cd5c2407b694dc9e');
 assert.deepEqual(CURRENT_COMPUTER_MODEL,COMPUTER_MODELS[CURRENT_COMPUTER_MODEL.id]);
 assert.equal(COMPUTER_MODELS[DECEMBER_13_2026_COMPUTER_MODEL.id],DECEMBER_13_2026_COMPUTER_MODEL);
 assert.equal(COMPUTER_MODELS[OCTOBER_2026_COMPUTER_MODEL.id],OCTOBER_2026_COMPUTER_MODEL);
 assert.equal(computerModelSearchPolicy(DECEMBER_13_2026_COMPUTER_MODEL.id),'fast500-v1');
 assert.equal(computerModelSearchPolicy(OCTOBER_2026_COMPUTER_MODEL.id),null);
 for(const model of Object.values(COMPUTER_MODELS)){
  const bytes=await readFile(new URL('../../../apps/web'+model.url,import.meta.url));
  assert.equal(bytes.length,model.bytes);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),model.sha256);
 }
 assert.equal(computerModelForCreation(undefined).id,'initial-1554');
 assert.equal(computerModelForUpgrade(undefined),OCTOBER_2026_COMPUTER_MODEL);
 assert.equal(computerModelForUpgrade('trained-20261212-0064'),null);
 assert.deepEqual(computerModelForCreation(CURRENT_COMPUTER_MODEL.id),CURRENT_COMPUTER_MODEL);
 assert.equal(computerModelForCreation('unpublished'),null);
 assert.deepEqual(Object.keys(COMPUTER_MODELS).sort(),['initial-1554','trained-20261029-1086','candidate-a-20261120-2323','candidate-b-20261124-1230','candidate-c-20261124-2626','trained-20261213-0064'].sort());
 assert.equal(computerModelForCreation('trained-20261212-0064'),null);
 await assert.rejects(readFile(new URL('../../../apps/web/computer/models/trained-20261212-0064.onnx',import.meta.url)),{code:'ENOENT'});
});

for(const retainedModelId of ['initial-1554','trained-20261029-1086'])test(`a retained ${retainedModelId} game changes model only on explicit upgrade and fences previous workers`,()=>{
 const input={ownerId:'owner',authContextId:'session',deviceId:'device',turnIndex:1,now:100};
 const old=changeComputerControl(createComputerControl('owner',{p1:null,p2:'babs'},retainedModelId),{...input,generation:0,action:'acquire'});
 const before=structuredClone(old);
 const next=changeComputerControl(old,{...input,generation:old.generation,action:'upgrade',targetModelId:CURRENT_COMPUTER_MODEL.id});
 assert.equal(old.modelId,retainedModelId);assert.deepEqual(old,before);
 assert.equal(next.modelId,CURRENT_COMPUTER_MODEL.id);assert.equal(next.generation,old.generation+1);
});
