import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {DEFENSIVE_2026_COMPUTER_MODEL} from '../../shared-types/src/computer-play.ts';
import {CANDIDATE_C_COMPUTER_MODEL,CURRENT_COMPUTER_MODEL,COMPUTER_PROFILES,computerEffectiveProfile,DECEMBER_17_2026_POLICY_HEAD_COMPUTER_MODEL,DECEMBER_17_2026_COMPUTER_MODEL,DECEMBER_16_2026_COMPUTER_MODEL,DECEMBER_13_2026_COMPUTER_MODEL,OCTOBER_2026_COMPUTER_MODEL,COMPUTER_MODELS,computerModelSearchPolicy,computerModelForCreation,computerModelForUpgrade,createComputerControl,changeComputerControl} from '../../shared-types/src/computer-play.ts';

test('the selected package and retained models have exact assets and cached creation keeps its original default',async()=>{
 assert.equal(CURRENT_COMPUTER_MODEL.id,'trained-20261217-0128');
 assert.equal(CURRENT_COMPUTER_MODEL.sha256,'8262960156619d68f24517a3671440eb7101681c7a679060a03c1f2d5da8d211');
 assert.equal(CURRENT_COMPUTER_MODEL.checkpoint,'b503122e25051eb8f5f0bdea2422d20dd7f831e7fc60deb7e4bb254acb597962');
 assert.deepEqual(CURRENT_COMPUTER_MODEL,COMPUTER_MODELS[CURRENT_COMPUTER_MODEL.id]);
 assert.deepEqual(CURRENT_COMPUTER_MODEL,DECEMBER_17_2026_POLICY_HEAD_COMPUTER_MODEL);
 assert.equal(DECEMBER_17_2026_COMPUTER_MODEL.id,'trained-20261217-2626');
 assert.equal(DECEMBER_17_2026_COMPUTER_MODEL.sha256,'c79c65b79f2205e0841104f543a0dcab7c758c33bce2fb6157830d198d94029e');
 assert.equal(DECEMBER_17_2026_COMPUTER_MODEL.checkpoint,'4d3bb8747e4470b853d3a1be3553a7ce9e9c927e2187a99973adbaa0ea45a645');
 assert.equal(CURRENT_COMPUTER_MODEL.url,'/computer/models/trained-20261217-0128.onnx');
 assert.equal(CURRENT_COMPUTER_MODEL.bytes,322842);
 assert.deepEqual(DECEMBER_13_2026_COMPUTER_MODEL,{id:'trained-20261213-0064',sha256:'fd388d4adde59542f365a687aa6df65f0fee62b4f5279c426eff3caa6ecb068e',bytes:322842,checkpoint:'ee30bde54a0ac10b134bc6815157734daac112e82c6a5638cd5c2407b694dc9e',url:'/computer/models/trained-20261213-0064.onnx',experimental:true});
 assert.equal(COMPUTER_MODELS[DECEMBER_13_2026_COMPUTER_MODEL.id],DECEMBER_13_2026_COMPUTER_MODEL);
 assert.equal(COMPUTER_MODELS[OCTOBER_2026_COMPUTER_MODEL.id],OCTOBER_2026_COMPUTER_MODEL);
 assert.equal(computerModelSearchPolicy(DECEMBER_13_2026_COMPUTER_MODEL.id),'fast500-v1');
 assert.equal(computerModelSearchPolicy(CURRENT_COMPUTER_MODEL.id),'fast500-v1');
 assert.equal(computerModelSearchPolicy(OCTOBER_2026_COMPUTER_MODEL.id),null);
 assert.equal(computerModelSearchPolicy('candidate-c-20261124-2626'),null,'saved Candidate C keeps stock calculation');
 assert.equal(computerModelSearchPolicy('candidate-b-20261124-1230'),null);
 assert.equal(computerModelSearchPolicy(DECEMBER_16_2026_COMPUTER_MODEL.id),'fast500-v1');
 assert.deepEqual(DECEMBER_16_2026_COMPUTER_MODEL,{id:'trained-20261216-0064',sha256:'dae6ce3e1f4d4629fdf68ea9cd78724bb9d7d2d28be7bccb4763344578f395e0',bytes:322842,checkpoint:'5266b5d4df955868a1e6d057b0dc26083cb1fa8f5ab48f95ac264c47b44c2d64',url:'/computer/models/trained-20261216-0064.onnx',experimental:true});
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
 assert.deepEqual(Object.keys(COMPUTER_MODELS).sort(),['initial-1554','trained-20261029-1086','candidate-a-20261120-2323','candidate-b-20261124-1230','candidate-c-20261124-2626','trained-20261213-0064','trained-20261216-0064','trained-20261217-2626','trained-20261217-0128','defense-20261229-0128'].sort());
 assert.equal(computerModelForCreation('trained-20261212-0064'),null);
 await assert.rejects(readFile(new URL('../../../apps/web/computer/models/trained-20261212-0064.onnx',import.meta.url)),{code:'ENOENT'});
});

for(const retainedModelId of ['initial-1554','trained-20261029-1086','candidate-a-20261120-2323','candidate-b-20261124-1230','candidate-c-20261124-2626','trained-20261213-0064','trained-20261216-0064','trained-20261217-2626'])test(`a retained ${retainedModelId} game changes model only on explicit upgrade and fences previous workers`,()=>{
 const input={ownerId:'owner',authContextId:'session',deviceId:'device',turnIndex:1,now:100};
 const old=changeComputerControl(createComputerControl('owner',{p1:null,p2:'babs'},retainedModelId),{...input,generation:0,action:'acquire'});
 const before=structuredClone(old);
 const next=changeComputerControl(old,{...input,generation:old.generation,action:'upgrade',targetModelId:CURRENT_COMPUTER_MODEL.id});
 assert.equal(old.modelId,retainedModelId);assert.deepEqual(old,before);
 assert.equal(next.modelId,CURRENT_COMPUTER_MODEL.id);assert.equal(next.generation,old.generation+1);
});

for(const profile of ['babs','tau','horus'])test(`new ${profile} control uses one selected model without changing an existing FD control`,()=>{
 const seats={p1:null,p2:profile};
 const retained=createComputerControl('owner',seats,'trained-20261213-0064');
 const before=structuredClone(retained);
 assert.equal(createComputerControl('owner',seats).modelId,'trained-20261217-0128');
 assert.deepEqual(retained,before);
 assert.equal(retained.modelId,'trained-20261213-0064');
});

// The same weights intentionally have separate runtime identities. A saved
// Candidate C game must not acquire FAST merely because its digest matches.
test('existing C weights gain FAST only under the new explicit package identity',()=>{
 assert.equal(CANDIDATE_C_COMPUTER_MODEL.id,'candidate-c-20261124-2626');
 assert.equal(CANDIDATE_C_COMPUTER_MODEL.sha256,'c79c65b79f2205e0841104f543a0dcab7c758c33bce2fb6157830d198d94029e');
 assert.equal(DECEMBER_17_2026_COMPUTER_MODEL.sha256,CANDIDATE_C_COMPUTER_MODEL.sha256);
 assert.equal(DECEMBER_17_2026_COMPUTER_MODEL.checkpoint,CANDIDATE_C_COMPUTER_MODEL.checkpoint);
 assert.notEqual(DECEMBER_17_2026_COMPUTER_MODEL.id,CANDIDATE_C_COMPUTER_MODEL.id);
 assert.notEqual(DECEMBER_17_2026_COMPUTER_MODEL.url,CANDIDATE_C_COMPUTER_MODEL.url);
 assert.equal(computerModelSearchPolicy(CANDIDATE_C_COMPUTER_MODEL.id),null);
 assert.equal(computerModelSearchPolicy('trained-20261217-2626'),'fast500-v1');
});

test('only the new head alias changes Tau effort; all retained profiles and proof versions remain literal',()=>{
 const profiles=['babs','tau','horus'];
 assert.deepEqual(profiles.map(p=>computerEffectiveProfile('trained-20261217-0128',p)).map(p=>[p.simulations,p.temperature,p.maxValueGap,p.version]),[[8,1,.1,'experimental-v1'],[128,.5,.05,'experimental-v1'],[128,.1,.01,'experimental-v1']]);
 for(const id of ['initial-1554','trained-20261029-1086','candidate-a-20261120-2323','candidate-b-20261124-1230','candidate-c-20261124-2626','trained-20261213-0064','trained-20261216-0064','trained-20261217-2626']){
  assert.deepEqual(profiles.map(p=>computerEffectiveProfile(id,p).simulations),[8,32,128]);
  for(const p of profiles)assert.equal(computerEffectiveProfile(id,p),COMPUTER_PROFILES[p]);
 }
 assert.deepEqual(profiles.map(p=>COMPUTER_PROFILES[p].simulations),[8,32,128]);
});

test('defensive package reuses exact P weights under an explicit new policy without promotion',()=>{
 assert.equal(DEFENSIVE_2026_COMPUTER_MODEL.id,'defense-20261229-0128');
 for(const key of ['sha256','bytes','checkpoint','url'])assert.equal(DEFENSIVE_2026_COMPUTER_MODEL[key],DECEMBER_17_2026_POLICY_HEAD_COMPUTER_MODEL[key]);
 assert.equal(computerModelSearchPolicy(DEFENSIVE_2026_COMPUTER_MODEL.id),'defense30-v1');
 assert.equal(computerModelSearchPolicy(DECEMBER_17_2026_POLICY_HEAD_COMPUTER_MODEL.id),'fast500-v1');
 assert.equal(computerModelForCreation(DEFENSIVE_2026_COMPUTER_MODEL.id).id,'defense-20261229-0128');
 for(const profile of ['babs','tau','horus'])assert.equal(computerEffectiveProfile(DEFENSIVE_2026_COMPUTER_MODEL.id,profile),computerEffectiveProfile(DECEMBER_17_2026_POLICY_HEAD_COMPUTER_MODEL.id,profile));
 assert.equal(createComputerControl('owner',{p1:null,p2:'horus'}).modelId,'trained-20261217-0128');
});
