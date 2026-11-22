'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),esbuild=require('esbuild');
function runtime(discovery,paused=false){
 const module={exports:{}},state={starts:0,warnings:0,discovery:0};
 const deps={'./aglit-drive-discovery.cjs':{ensureAglitDrive:()=>{state.discovery++;return discovery();}},'./project-share-registry.cjs':{ProjectShareRegistry:class{start(){state.starts++;}}},'./account-folder-sync':{AccountFolderSync:class{start(){state.starts++;}}}};
 vm.runInNewContext(esbuild.transformSync(fs.readFileSync(path.join(__dirname,'folder-sync-service.ts'),'utf8'),{loader:'ts',format:'cjs'}).code,{
  module,exports:module.exports,require:n=>deps[n]??{},process:{env:paused?{AGLIT_FOLDER_SYNC_PAUSED:'1'}:{}},
  console:{warn(){state.warnings++;}},Symbol});
 return {state,start:()=>new module.exports.FolderSyncService({userDataPath:'fixture-no-profile-opened'})};
}
test('normal sync startup automatically schedules discovery without waiting for the OS',async()=>{
 let complete;const r=runtime(()=>new Promise(resolve=>{complete=resolve;}));
 r.start();assert.equal(r.state.discovery,1);assert.equal(r.state.starts,2);
 complete({status:'ready'});await new Promise(setImmediate);assert.equal(r.state.warnings,0);
});
test('a native shortcut failure cannot stop either sync supervisor',async()=>{
 const r=runtime(()=>Promise.reject(Error('permission denied')));
 r.start();assert.equal(r.state.starts,2);await new Promise(setImmediate);assert.equal(r.state.warnings,1);
});
test('migration pause prevents discovery and sync allocation',()=>{
 const r=runtime(()=>{throw Error('must not run');},true);assert.throws(r.start,/paused for migration/);
 assert.equal(r.state.starts,0);assert.equal(r.state.discovery,0);
});
