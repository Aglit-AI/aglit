const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { transformSync } = require('esbuild');
const loaded = {exports:{}};
vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname,'normalizeStorybookDefaults.ts'),'utf8'),{loader:'ts',format:'cjs'}).code,{module:loaded,exports:loaded.exports,structuredClone});
const {normalizeStorybookDefaults:normalize}=loaded.exports;
const legacy={version:1,avatar:{name:'Lucas',format:'gif',url:'/models/lucas-transparent-idle-v2.gif'},background:{color:'#d8dfd5'},actions:[]};
const defaults={...legacy,background:{color:'#e5d5b4',url:'/models/lucas-office-v1.png'}};
test('legacy host gray Lucas default uses the bundled office plate',()=>{
 const scene=normalize(legacy,undefined,defaults);
 assert.equal(scene.background.url,'/models/lucas-office-v1.png');
 assert.equal(scene.avatar,legacy.avatar);
 assert.equal(legacy.background.url,undefined);
});
test('explicit gray settings and custom scenes are preserved',()=>{
 assert.equal(normalize(legacy,true,defaults),legacy);
 const custom={...legacy,background:{color:'#123456'}};
 assert.equal(normalize(custom,undefined,defaults),custom);
 const photo={...legacy,background:{color:'#d8dfd5',url:'https://example.com/background.png'}};
 assert.equal(normalize(photo,undefined,defaults),photo);
});
test('unconfigured new hosts get independent employee defaults',()=>{
 const scene=normalize(legacy,false,defaults);
 scene.background.color='#000000';
 assert.equal(defaults.background.color,'#e5d5b4');
});
