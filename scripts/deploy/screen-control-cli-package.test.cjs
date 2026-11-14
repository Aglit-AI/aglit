'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {createRequire}=require('node:module');
const entry=path.join(__dirname,'npm-package-release.cjs');
const root=path.resolve(__dirname,'../..');
function fixture(overrides={}) {
 const module={exports:{}};const ownRequire=createRequire(entry);
 vm.runInNewContext(fs.readFileSync(entry,'utf8'),{module,exports:module.exports,__dirname,__filename:entry,process,Buffer,console,require:id=>id==='node:fs'?{...fs,...overrides}:ownRequire(id)});
 return module.exports;
}
function scratch(fn){const target=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'aglit-cli-package-test-')));try{return fn(target);}finally{fs.rmSync(target,{recursive:true,force:true});}}
test('closed CLI publication contains standalone Screen Control modules and canonical identity',()=>scratch(target=>{
 fixture().prepare(target,{bootstrap:true});
 assert.equal(fs.readFileSync(path.join(target,'src/screen-control-identity.cjs'),'utf8'),fs.readFileSync(path.join(root,'packages/desktop-app/shared/screen-control-identity.cjs'),'utf8'));
 assert.equal(typeof require(path.join(target,'src/screen-control.cjs')).screenControlCommand,'function');
}));
test('stale packaged identity fails before any package bytes are written',()=>scratch(target=>{
 const release=fixture({readFileSync(file,...args){const bytes=fs.readFileSync(file,...args);return file===path.join(root,'packages/cli/src/screen-control-identity.cjs')?bytes+'\n// stale\n':bytes;}});
 assert.throws(()=>release.prepare(target,{bootstrap:true}),error=>error.code==='RELEASE_SCREEN_CONTROL_IDENTITY_STALE');
 assert.deepEqual(fs.readdirSync(target),[]);
}));
test('incomplete Screen Control module cohort fails before package creation',()=>scratch(target=>{
 const release=fixture({readdirSync(file,...args){const names=fs.readdirSync(file,...args);return file===path.join(root,'packages/cli/src')?names.filter(name=>name!=='screen-control-identity.cjs'):names;}});
 assert.throws(()=>release.prepare(target,{bootstrap:true}),error=>error.code==='RELEASE_SOURCE_COHORT');
 assert.deepEqual(fs.readdirSync(target),[]);
}));
