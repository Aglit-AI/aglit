'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),esbuild=require('esbuild');
test('explicit startup pause rejects before allocating either synchronization supervisor',()=>{
 let allocations=0;
 const module={exports:{}},source=fs.readFileSync(path.join(__dirname,'folder-sync-service.ts'),'utf8');
 const code=esbuild.transformSync(source,{loader:'ts',format:'cjs'}).code;
 const dependencies={'./project-share-registry.cjs':{ProjectShareRegistry:class{constructor(){allocations++;}}},'./account-folder-sync':{AccountFolderSync:class{constructor(){allocations++;}}}};
 vm.runInNewContext(code,{module,exports:module.exports,require:name=>dependencies[name]??{},process:{env:{AGLIT_FOLDER_SYNC_PAUSED:'1'}},Symbol});
 assert.throws(()=>new module.exports.FolderSyncService({userDataPath:'original-profile'}),/paused for migration/);
 assert.throws(()=>module.exports.folderSync({userDataPath:'original-profile'}),/paused for migration/);
 assert.equal(allocations,0);
});
