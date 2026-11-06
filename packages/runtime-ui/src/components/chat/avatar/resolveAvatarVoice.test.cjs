const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { transformSync } = require('esbuild');
const loaded={exports:{}};
vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname,'resolveAvatarVoice.ts'),'utf8'),{loader:'ts',format:'cjs'}).code,{module:loaded,exports:loaded.exports,setTimeout,clearTimeout});
const {resolveAvatarVoice} = loaded.exports;
test('an unavailable avatar tool does not prevent voice startup',async()=>{
 assert.equal(await resolveAvatarVoice(async()=>{throw Error('Tool unavailable')},'cove'),'cove');
});
test('an unresponsive cosmetic read has a bounded wait',async()=>{
 const result=resolveAvatarVoice(()=>new Promise(()=>{}),'juniper',15);
 assert.equal(await Promise.race([result,new Promise((_,reject)=>setTimeout(()=>reject(Error('Voice startup stalled')),500))]),'juniper');
});
test('an available saved voice wins, and absent cosmetic voice preserves employee selection',async()=>{
 assert.equal(await resolveAvatarVoice(async()=>({state:{voice:'juniper'}}),'cove'),'juniper');
 assert.equal(await resolveAvatarVoice(async()=>({state:{}})),undefined);
});
test('a late tool result cannot change the already selected voice',async()=>{
 let finish;
 const result=await resolveAvatarVoice(()=>new Promise(resolve=>{finish=resolve}),'cove',5);
 finish({state:{voice:'juniper'}});
 assert.equal(result,'cove');
});
