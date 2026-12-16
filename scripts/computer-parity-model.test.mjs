import test from 'node:test';
import assert from 'node:assert/strict';
import {computerParityModel,computerParityModelFromArgs} from './computer-parity-model.mjs';

test('default browser proof selects the exact current model',()=>{
  assert.equal(computerParityModel().id,'trained-20261216-0064');
});
test('explicit candidate browser proof retains its own immutable identity',()=>{
  const model=computerParityModel('candidate-a-20261120-2323');
  assert.equal(model.id,'candidate-a-20261120-2323');
  assert.equal(model.sha256,'1229c22869d8122a5b3b2add4bdd4e0d0e0dcd82df063cf7ff31b20cab179c0e');
  assert.equal(model.url,'/computer/models/candidate-a-20261120-2323.onnx');
});
test('an unknown requested candidate never substitutes the incumbent',()=>{
  assert.throws(()=>computerParityModel('unpublished-candidate'),/Unknown computer model/);
});
test('command arguments default only when the model flag is absent',()=>{
  assert.equal(computerParityModelFromArgs(['--corpus','states.json']).id,'trained-20261216-0064');
  assert.equal(computerParityModelFromArgs(['--model-id','candidate-a-20261120-2323','--out','proof.json']).id,'candidate-a-20261120-2323');
  for(const args of [['--model-id'],['--model-id','--out','proof.json'],['--model-id',' ']])
    assert.throws(()=>computerParityModelFromArgs(args),/Missing value for --model-id/);
  assert.throws(()=>computerParityModelFromArgs(['--model-id','candidate-a-20261120-2323','--model-id','trained-20261029-1086']),/Duplicate --model-id/);
  assert.throws(()=>computerParityModelFromArgs(['--model-id','unpublished-candidate']),/Unknown computer model/);
});

test('current browser proof has the selected export and retained models keep their immutable identities',()=>{assert.equal(computerParityModel().sha256,'dae6ce3e1f4d4629fdf68ea9cd78724bb9d7d2d28be7bccb4763344578f395e0');assert.throws(()=>computerParityModel('trained-20261212-0064'),/Unknown computer model/);assert.equal(computerParityModel('trained-20261029-1086').sha256,'f5b0f38763f290eaecf7f1958738342bb327f42efe95b5021b1f59b2b78f8a0f');});

test('explicit retained FD browser proof never substitutes the selected successor',()=>{
 const model=computerParityModel('trained-20261213-0064');
 assert.equal(model.sha256,'fd388d4adde59542f365a687aa6df65f0fee62b4f5279c426eff3caa6ecb068e');
 assert.equal(model.checkpoint,'ee30bde54a0ac10b134bc6815157734daac112e82c6a5638cd5c2407b694dc9e');
 assert.equal(model.url,'/computer/models/trained-20261213-0064.onnx');
});
