'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {validateContext,validateReceipt}=require('./mobile-staging-pipeline.cjs');
const source='a'.repeat(40),env={AGLIT_PIPELINE_SOURCE_COMMIT:source,AGLIT_PIPELINE_RUN_ID:'12345678-1234-1234-1234-123456789012',AGLIT_PIPELINE_CACHE_DIRECTORY:'/private/cache',AGLIT_PIPELINE_RESULT_FILE:'/private/attempt/command-result.json'};
test('staging command requires an exact admitted source and run',()=>{assert.equal(validateContext(env,source).source,source);assert.throws(()=>validateContext({...env,AGLIT_PIPELINE_SOURCE_COMMIT:'b'.repeat(40)},source));assert.throws(()=>validateContext({...env,AGLIT_PIPELINE_RUN_ID:''},source));});
test('relative cache or result paths cannot select a candidate',()=>{for(const key of ['AGLIT_PIPELINE_CACHE_DIRECTORY','AGLIT_PIPELINE_RESULT_FILE'])assert.throws(()=>validateContext({...env,[key]:'relative'},source));});
const receipt={kind:'aglit-staging-ios-build-v1',sourceCommit:source,bundleId:'ai.aglit.mobile.staging',internalOnly:true,uploaded:false,ipa:'/private/AglitAI.ipa',sha256:'c'.repeat(64)};
test('normal staging producer receipt is accepted',()=>{assert.equal(validateReceipt(receipt,source),receipt)});
test('production and foreign-source artifacts cannot be uploaded as staging',()=>{for(const change of [{bundleId:'ai.aglit.mobile'},{sourceCommit:'b'.repeat(40)},{kind:'production'}])assert.throws(()=>validateReceipt({...receipt,...change},source));});
test('previously uploaded or non-internal artifacts are rejected',()=>{for(const change of [{uploaded:true},{internalOnly:false},{ipa:'relative'},{sha256:'invalid'}])assert.throws(()=>validateReceipt({...receipt,...change},source));});
test('actual Mobile config compiles with independent automatic staging build and staging TestFlight',()=>{
 const root=path.resolve(__dirname,'../../..');const YAML=require(path.join(root,'node_modules/yaml'));const {compilePipelineConfig}=require(path.join(root,'packages/pipeline-app/src/pipeline-config.cjs'));
 const config=YAML.parse(fs.readFileSync(path.join(root,'packages/mobile-app/.aglit/pipelines.yaml'),'utf8'));const plan=compilePipelineConfig(config),build=plan.nodes.find(x=>x.key==='staging-ios/build'),upload=plan.nodes.find(x=>x.key==='staging-ios/testflight');
 assert.equal(build.command,'build:staging:ios');assert.equal(build.retry,'automatic');assert.equal(build.platform,'darwin');assert.equal(upload.command,'deploy:staging:testflight');assert.deepEqual(upload.needs,['staging-ios/build']);assert.equal(plan.nodes.find(x=>x.key==='ios/build').command,'build:ios');
 const scripts=JSON.parse(fs.readFileSync(path.join(root,'packages/mobile-app/package.json'))).scripts;assert.equal(scripts[build.command],'node scripts/mobile-staging-pipeline.cjs build');assert.equal(scripts[upload.command],'node scripts/mobile-staging-pipeline.cjs testflight');
});
