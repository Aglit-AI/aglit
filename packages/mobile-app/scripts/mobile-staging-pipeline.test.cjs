'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {validateContext,validateReceipt,assertStagingAppIdentity}=require('./mobile-staging-pipeline.cjs');
const source='a'.repeat(40),env={AGLIT_PIPELINE_SOURCE_COMMIT:source,AGLIT_PIPELINE_RUN_ID:'12345678-1234-1234-1234-123456789012',AGLIT_PIPELINE_CACHE_DIRECTORY:'/private/cache',AGLIT_PIPELINE_RESULT_FILE:'/private/attempt/command-result.json'};
test('staging command requires an exact admitted source and run',()=>{assert.equal(validateContext(env,source).source,source);assert.throws(()=>validateContext({...env,AGLIT_PIPELINE_SOURCE_COMMIT:'b'.repeat(40)},source));assert.throws(()=>validateContext({...env,AGLIT_PIPELINE_RUN_ID:''},source));});
test('relative cache or result paths cannot select a candidate',()=>{for(const key of ['AGLIT_PIPELINE_CACHE_DIRECTORY','AGLIT_PIPELINE_RESULT_FILE'])assert.throws(()=>validateContext({...env,[key]:'relative'},source));});
const receipt={kind:'aglit-staging-ios-build-v1',sourceCommit:source,bundleId:'ai.aglit.mobile.staging',internalOnly:true,uploaded:false,ipa:'/private/AglitAI.ipa',sha256:'c'.repeat(64)};
test('normal staging producer receipt is accepted',()=>{assert.equal(validateReceipt(receipt,source),receipt)});
test('production and foreign-source artifacts cannot be uploaded as staging',()=>{for(const change of [{bundleId:'ai.aglit.mobile'},{sourceCommit:'b'.repeat(40)},{kind:'production'}])assert.throws(()=>validateReceipt({...receipt,...change},source));});
test('previously uploaded or non-internal artifacts are rejected',()=>{for(const change of [{uploaded:true},{internalOnly:false},{ipa:'relative'},{sha256:'invalid'}])assert.throws(()=>validateReceipt({...receipt,...change},source));});
test('each Mobile platform builds both app identities and gates its public store release',()=>{
 const root=path.resolve(__dirname,'../../..');
 const YAML=require(path.join(root,'node_modules/yaml'));
 const {compilePipelineConfig}=require(path.join(root,'packages/pipeline-app/src/pipeline-config.cjs'));
 const {nodes}=compilePipelineConfig(YAML.parse(fs.readFileSync(path.join(root,'packages/mobile-app/.aglit/pipelines.yaml'),'utf8')));
 const scripts=JSON.parse(fs.readFileSync(path.join(root,'packages/mobile-app/package.json'))).scripts;
 const byKey=new Map(nodes.map(node=>[node.key,node]));
 assert.deepEqual([...new Set(nodes.map(node=>node.branch))],['ios','android']);
 for(const [branch,stagingCommand,storeTestKey,releaseCommand] of [
  ['ios','deploy:staging:testflight','testflight','deploy:ios:review'],
  ['android','deploy:staging:android','internal','deploy:android:review'],
 ]){
  const build=byKey.get(branch+'/build'),staging=byKey.get(branch+'/staging');
  const candidate=byKey.get(branch+'/'+storeTestKey),production=byKey.get(branch+'/production');
  assert.equal(scripts[build.command],'node scripts/mobile-pipeline-build.cjs '+branch);
  assert.equal(build.retry,'automatic');
  assert.equal(build.employeeId,branch==='ios'?'39469cef-b153-4de8-8975-ef881ec5c4ee':'904b8eea-ec3b-4dc8-aa45-73bbb6be4610');
  assert.notEqual(build.enabledByDefault,false);
  assert.equal(staging.command,stagingCommand);
  assert.deepEqual(staging.needs,[build.key]);
  assert.equal(candidate.employeeId,build.employeeId);
  assert.equal(staging.employeeId,build.employeeId);
  assert.equal(production.employeeId,build.employeeId);
  assert.equal(production.command,releaseCommand);
  assert.equal(production.manualApproval,true);
  assert.equal(production.enabledByDefault,false);
  assert(production.needs.length&&production.needs.every(key=>byKey.get(key).needs.includes(candidate.key)));
  assert.equal(byKey.get(branch+'/verify-production').employeeId,build.employeeId);
 }
});

// Exercise the ACTUAL factory without importing deployment side effects or
// reading signing credentials. Only its ASC/config/JWT dependencies are replaced.
function readOnlyClient(appId,request){
 const code=fs.readFileSync(path.join(__dirname,'deploy-ios.js'),'utf8');
 const start=code.indexOf('function createReadOnlyAppStoreClient() {'),end=code.indexOf('\nmodule.exports = {',start);
 assert(start>=0&&end>start);const deadlines=[];
 const factory=require('node:vm').runInNewContext('('+code.slice(start,end).trim()+')',{
  resolveAppStoreConnectApiConfig:()=>({appId}),createAppStoreConnectJwt:()=> 'component-token',ascRequest:request,
  AbortSignal:{timeout(ms){deadlines.push(ms);return AbortSignal.timeout(ms);}},
 });
 return {client:factory(),deadlines};
}
test('actual read-only factory and staging helper use fixed identity and bounded build GETs',async()=>{
 const calls=[],{client,deadlines}=readOnlyClient('6831792164',async(token,route,options)=>{calls.push({route,options});assert.equal(token,'component-token');return {data:{attributes:{bundleId:'ai.aglit.mobile.staging'}}};});
 await assertStagingAppIdentity(client);
 assert.equal(calls[0].route,'/apps/6831792164?fields[apps]=bundleId');assert.equal(calls[0].options.method,'GET');assert(calls[0].options.signal instanceof AbortSignal);
 await client.get('/builds?filter[app]=6831792164&limit=1');assert.equal(calls[1].options.method,'GET');assert.deepEqual(deadlines,[20000,20000]);
 for(const route of ['/apps/6831792164?fields[apps]=bundleId','/builds','https://example.invalid/builds?','/users?'])await assert.rejects(client.get(route),/Fixed read-only App Store build query required/);
 assert.equal(calls.length,2);
});
test('staging app identity rejects wrong configured app before reading and preserves read/bundle errors',async()=>{
 let reads=0;const wrong=readOnlyClient('123',async()=>{reads++;return {data:{attributes:{bundleId:'ai.aglit.mobile.staging'}}};}).client;
 await assert.rejects(assertStagingAppIdentity(wrong),/Exact existing staging App Store app required/);assert.equal(reads,0);
 const failure=Error('component-read-error'),broken=readOnlyClient('6831792164',async()=>{throw failure;}).client;
 await assert.rejects(assertStagingAppIdentity(broken),error=>error===failure);
 for(const result of [null,{}, {data:{attributes:{bundleId:'ai.aglit.mobile'}}}]){
  const client=readOnlyClient('6831792164',async()=>result).client;await assert.rejects(assertStagingAppIdentity(client),/Exact existing staging App Store app required/);
 }
 await assert.rejects(assertStagingAppIdentity({appId:'6831792164'}),/Exact existing staging App Store app required/);
 const invalid=readOnlyClient('../apps/6831792164',async()=>{reads++;}).client;await assert.rejects(invalid.getAppIdentity(),/Fixed App Store app identity required/);assert.equal(reads,0);
});
