const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ts=require('typescript');

function fixture({cancel=false, unavailable=false, loseOwner=false}={}) {
 let screen=false,input=false,polls=0;const events=[];let guide,inputRequested=false;
 const owner=()=>unavailable || loseOwner && polls>0 ? undefined : {
   protocolVersion:1,environment:'staging',bundleIdentifier:'ai.aglit.screen-control.staging',
   bundlePath:'/stable/Aglit Screen Control (Staging).app',servicePid:42,
   screenRecording:screen?'granted':'denied',screenCaptureGranted:screen,
   accessibilityTrusted:input,allGranted:screen&&input
 };
 const code=ts.transpileModule(fs.readFileSync(path.join(__dirname,'computer-use-permissions.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const exports={};
 vm.runInNewContext(code,{exports,process:{platform:'darwin'},console,Promise,
   setTimeout(fn){polls++;if(cancel)guide.cancelled=true;else {if(polls>=3)screen=true;if(inputRequested&&polls>=6)input=true;}fn();},
   require(id){return {
     electron:{shell:{},desktopCapturer:{},systemPreferences:{isTrustedAccessibilityClient(){throw Error('Parent permission must not be requested');}}},
     '../api/src/utils/permission-manager':{PermissionManager:{
       getScreenRecordingStatus(){throw Error('Parent capture grant must not be read');},
       checkAccessibilityStatus(){throw Error('Parent input grant must not be read');},
       openScreenRecordingSettings:async()=>{events.push('open-capture');return true;},
       openAccessibilitySettings:async()=>{events.push('open-input');return true;}
     }},
     './persistent-capture-permissions':{
       SCREEN_CONTROL_IDENTITY:{environment:'staging',appId:'ai.aglit.screen-control.staging',productName:'Aglit Screen Control (Staging)'},
       screenControlPermissionStatus:async request=>{if(request){events.push('request-'+request);if(request==='accessibility')inputRequested=true;}return owner();}
     },
     './computer-use-permission-guide':{createComputerUsePermissionGuide:(_settings,_icon,name)=>{
       assert.equal(name(),'Aglit Screen Control (Staging)');
       return guide={cancelled:false,show:async p=>events.push('show-'+p),finish:async()=>events.push('finish'),close(){events.push('close');this.cancelled=true;}};
     }}
   }[id]??(()=>{throw Error('Unexpected import '+id)})();}});
 return{api:exports,events,polls:()=>polls};
}
test('capture and control wait separately for the same native owner, never the parent app',async()=>{
 const f=fixture();
 let result=await f.api.requestComputerUsePermissions({permission:'screen-recording',permissionAppName:'Wrong parent name'});
 assert.equal(result.permissions.screenRecording,'granted');assert.equal(result.permissions.accessibility,'denied');
 assert.equal(f.polls(),3);assert(!f.events.includes('request-accessibility'));
 result=await f.api.requestComputerUsePermissions({permission:'accessibility'});
 assert.equal(result.permissions.accessibility,'granted');assert.equal(f.polls(),6);
 assert(f.events.indexOf('request-accessibility')>f.events.indexOf('request-screen-recording'));
 assert(f.events.includes('finish'));
});
test('cancellation stops setup before the control pane and never reports success',async()=>{
 const f=fixture({cancel:true});await assert.rejects(f.api.requestComputerUsePermissions(),/cancelled/);
 assert(!f.events.includes('request-accessibility'));assert(!f.events.includes('finish'));
});
test('missing or lost native owner fails closed instead of advancing or waiting forever',async()=>{
 for(const options of [{unavailable:true},{loseOwner:true}]) {
   const f=fixture(options);await assert.rejects(f.api.requestComputerUsePermissions(),/unavailable|incompatible/);
   assert(!f.events.includes('request-accessibility'));assert(!f.events.includes('finish'));
 }
});
