import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {nodeInventory,verifyInventory} from '../inventory.mjs';
const cwd=fileURLToPath(new URL('../../../',import.meta.url));
const scripts=JSON.parse(readFileSync(new URL('../../../package.json',import.meta.url),'utf8')).scripts;
const suites=[
 {id:'computer-unit',script:'test:computer-player:unit',names:['representation','search','search-fallback','tactics','exploration','response-deadline','response-defense']},
 {id:'computer-integration',script:'test:computer-player:integration',names:['transition','defensive-ending.integration','end-turn.integration','partial-legality','cache-pilot','exploration.integration','model-release.integration','fast-select']},
];
for(const {id,script,names} of suites)test(`${id} receipt inventory includes every declared test and retains existing files`,()=>{
 const expected=names.map(name=>`packages/computer-player/tests/${name}.test.mjs`);
 const command=scripts[script].split(/\s+/);assert.deepEqual(command.slice(0,2),['node','scripts/run-node-tests.mjs']);
 assert.deepEqual(command.slice(2),expected,'declared suite retains the exact expected files');
 assert.deepEqual(nodeInventory(id,cwd).map(file=>path.relative(cwd,file)),expected);
 const actualReceipt={tests:expected.map(file=>({file}))};
 assert.deepEqual(verifyInventory(nodeInventory(id,cwd),actualReceipt,cwd),{expected,missing:[],unexpected:[]});
 // The historical omitted entry reproduces the reported receipt failure.
 assert.deepEqual(verifyInventory(expected.slice(0,-1),actualReceipt,cwd).unexpected,[expected.at(-1)]);
});
test('computer receipt verification still exposes missing and unrelated unexpected tests',()=>{
 const expected=nodeInventory('computer-unit',cwd),unrelated='packages/computer-player/tests/unregistered.test.mjs';
 const observed={tests:[...expected.slice(1).map(file=>({file})),{file:unrelated}]};
 const result=verifyInventory(expected,observed,cwd);
 assert.deepEqual(result.missing,['packages/computer-player/tests/representation.test.mjs']);
 assert.deepEqual(result.unexpected,[unrelated]);
});
