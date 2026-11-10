'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {projectKnownAuthority}=require('./package-output-references.cjs');
const {descriptor}=require('../../packages/desktop-app/shared/desktop-environment.cjs');
function operation(environment){
 return {kind:'aglit-native-package-build-operation-v1',version:1,id:'00000000-0000-4000-8000-000000000001',action:'build',packageName:'desktop-app',platform:'mac',sourceRoot:'/unselected-fixture/source',source:'a'.repeat(40),marketingVersion:'1.0.0',stateFile:'/unselected-fixture/source/.deploy-state/desktop-app-package.json',resourceJobId:null,outputSuffix:'00000000-0000-4000-8000-000000000002',plannedOutputs:{workspace:'/unselected-fixture/output',outputDirectory:'/unselected-fixture/output/artifacts',customerOutput:null,controllerOutput:null},createdAt:'2026-11-08T00:00:00.000Z',owner:{pid:1,parentPid:0,platform:'darwin'},previousReceiptSha256:null,state:'built',selectReceipt:true,outputLifecycleVersion:1,allocationSha256:'b'.repeat(64),...(environment?{aglitDesktopEnvironment:{...descriptor(environment)}}:{})};
}
const project=(value,closed=true)=>projectKnownAuthority('normal-package-operation',value,{nativeProducerClosed:closed});
test('legacy Desktop operation still discovers its original receipt',()=>{
 const value=operation(),r=project(value);assert.equal(r.unknownReaders.length,0);assert.ok(r.discover.some(x=>x.path===value.stateFile));
});
for(const environment of ['dev','staging'])test(environment+' operation accepts the exact public identity and discovers its receipt',()=>{
 const value=operation(environment),r=project(value);assert.equal(r.unknownReaders.length,0);assert.ok(r.discover.some(x=>x.path===value.stateFile));assert.equal(r.references.length,0);
});
test('environment identity does not retire an unresolved native producer',()=>{
 const r=project(operation('staging'),false);assert.ok(r.unknownReaders.some(x=>x.family==='native-package-producer'));assert.ok(r.references.some(x=>x.exactPath==='/unselected-fixture/output/artifacts'));
});
test('an additional environment key remains unknown',()=>{
 const value=operation('dev');value.aglitDesktopEnvironment.extra=true;assert.equal(project(value).unknownReaders.length,1);
});
test('a mixed environment origin remains unknown',()=>{
 const value=operation('staging');value.aglitDesktopEnvironment.appOrigin='https://dev.aglit.ai';assert.equal(project(value).unknownReaders.length,1);
});
test('Host operations cannot acquire Desktop environment metadata',()=>{
 const value=operation('dev');value.packageName='host-app';assert.equal(project(value).unknownReaders.length,1);
});
test('unknown operation fields still protect outputs',()=>{
 const value=operation('dev');value.otherAuthority=true;assert.equal(project(value).unknownReaders.length,1);
});

