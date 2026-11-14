const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const vm=require('node:vm');const ts=require('typescript');
function fixture({cancel=false}={}){
 let screen=false,input=false,polls=0;const events=[];let guide;
 const code=ts.transpileModule(fs.readFileSync(path.join(__dirname,'computer-use-permissions.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;const exports={};
 vm.runInNewContext(code,{exports,process:{platform:'darwin'},console,Promise,setTimeout(fn){polls++;if(cancel)guide.cancelled=true;else if(polls===3)screen=true;fn();},require(id){return {
 electron:{shell:{},desktopCapturer:{},systemPreferences:{isTrustedAccessibilityClient(){events.push('request-input');input=true;}}},
 '../api/src/utils/permission-manager':{PermissionManager:{getScreenRecordingStatus:()=>screen?'granted':'denied',checkAccessibilityStatus:async()=>input?'granted':'denied',requestScreenRecordingPermission:async()=>{events.push('request-capture');return{}},openScreenRecordingSettings:async()=>{events.push('open-capture');return true},openAccessibilitySettings:async()=>{events.push('open-input');return true}}},
 './persistent-capture-permissions':{usesPersistentCaptureService:()=>false},
 './computer-use-permission-guide':{createComputerUsePermissionGuide:()=>guide={cancelled:false,show:async p=>events.push('show-'+p),finish:async()=>events.push('finish'),close(){},pause:async()=>events.push('pause')}}
 }[id]??(()=>{throw Error('Unexpected import '+id)})();}});
 return{api:exports,events,polls:()=>polls};
}
test('capture step waits for detected approval and never requests screen control',async()=>{
 const f=fixture();const result=await f.api.requestComputerUsePermissions({permission:'screen-recording'});assert.equal(result.permissions.screenRecording,'granted');assert.equal(result.permissions.accessibility,'denied');assert.equal(f.polls(),3);assert(!f.events.includes('request-input'));
 await f.api.requestComputerUsePermissions({permission:'accessibility'});assert(f.events.indexOf('request-input')>f.events.indexOf('request-capture'));assert(f.events.includes('finish'));
});
test('cancelling the guide stops setup without opening the next permission pane',async()=>{
 const f=fixture({cancel:true});await assert.rejects(f.api.requestComputerUsePermissions(),/cancelled/);assert(!f.events.includes('request-input'));assert(!f.events.includes('finish'));
});
