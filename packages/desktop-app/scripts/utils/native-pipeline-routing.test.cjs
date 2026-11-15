'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto'),ts=require('typescript');
const root=path.resolve(__dirname,'../../../..');
function load(relative,mocks={}){const filename=path.join(root,relative),module={exports:{}};const output=ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,esModuleInterop:true,target:ts.ScriptTarget.ES2022},reportDiagnostics:true});assert.deepEqual(output.diagnostics,[]);vm.runInNewContext(output.outputText,{require:name=>Object.hasOwn(mocks,name)?mocks[name]:require(name),module,exports:module.exports,Buffer,process,console,Headers,Request,Response,URL,AbortSignal,TextEncoder,TextDecoder,atob,btoa,crypto:crypto.webcrypto,fetch:mocks.fetch??global.fetch},{filename});return module.exports;}
const source='11111111-1111-4111-8111-111111111111',target='22222222-2222-4222-8222-222222222222',email='owner@example.invalid';
const pair=()=>crypto.generateKeyPairSync('rsa',{modulusLength:2048});
const a=pair(),b=pair();
const pub=key=>key.export({type:'spki',format:'pem'}),fp=key=>crypto.createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('hex');
const fixtures=()=>({membership:{devices:[source,target].map(deviceId=>({deviceId,registrationType:'personal',enabled:true}))},catalog:{authenticatedEmail:email,devices:[[source,a],[target,b]].map(([deviceId,key])=>({deviceId,enabled:true,identityPublicKey:pub(key.publicKey),identityFingerprint:fp(key.publicKey)}))}});
const helperMocks={'../provider/user-model-connections':{},'../../utils/public-api-client':{},'../../config/remote-config':{}};
test('a later queued request does not interrupt the original source preparation', async () => {
 const {createExternalNodeService}=require('../../../pipeline-app/src/device-pipeline-external.cjs');
 const files=new Map(), pipelineId='pipeline-fixture', configPath='packages/mobile-app/.aglit/pipelines.yaml';
 const command='build:ios', script='fixture-build', configRevision='b'.repeat(64);
 const nodes=['staging-ios/build','ios/build'].map(key=>({key,command}));
 let second, prepared=false, service;
 const owner={sourceDeviceId:source,targetDeviceId:target,scopeKind:'owner-account',ownerId:'owner',
  sourceKeyFingerprint:fp(a.publicKey),targetKeyFingerprint:fp(b.publicKey)};
 service=createExternalNodeService({stateRoot:'/fixture',read:(f,v)=>files.get(f)??v,
  atomic:(f,v)=>files.set(f,structuredClone(v)),getPipeline:()=>({nodes}),validateRepositoryUrl(){},validateBranch:()=>true,
  repositoryIdentity:v=>v,isDraining:()=>false,externalRepository:async()=>({}),git:async()=>'',
  discover:async()=>[{configPath,configRevision,nodes,packagePath:'packages/mobile-app',sourcePaths:[],config:{}}],
  source:async()=>JSON.stringify({scripts:{[command]:script}}),cacheRoot:()=>'/fixture/cache',
  prepareBuildSource:async (_repo,_directory,_source,_paths,_owner,revalidate)=>{
   second=await service.admitExternalNode({...admission,nodeKey:'ios/build',sourceAttemptId:crypto.randomUUID()},owner);
   assert.equal(second.status,'preparing');
   await revalidate();
   prepared=true;
  },
  readWorktreeHead:async()=>{throw Object.assign(Error('Fixture stops before execution'),{pipelineNativeExecutionNotStarted:true});},
 },{externalAdmissionPolicy:async()=>({allowed:true,revalidate:async()=>true,close:async()=>{}})});
 const grant=await service.createNativeAuthorization({...owner,sourcePipelineId:pipelineId,actorEmail:email,
  repositoryUrl:'https://example.invalid/repo.git',branch:'master',configPath});
 const admission={authorizationId:grant.id,pipelineId,runId:crypto.randomUUID(),sourceAttemptId:crypto.randomUUID(),
  nodeKey:'staging-ios/build',sourceCommit:'a'.repeat(40),configRevision,kind:'command',command,
  scriptSha256:crypto.createHash('sha256').update(script).digest('hex')};
 const first=await service.admitExternalNode(admission,owner);
 await service.tick();
 const receipt=await service.getExternalNodeReceipt(first.id,{...owner,authorizationId:grant.id});
 assert.equal(prepared,true);
 assert.equal(receipt.closureConfirmed,true);
 assert.equal(receipt.executionStarted,false);
 assert.equal((await service.getExternalNodeReceipt(second.id,{...owner,authorizationId:grant.id})).status,'preparing');
 const file='/fixture/external/receipts/'+second.id+'.json';
 const interrupted={...files.get(file),status:'interrupted',reason:'Original external target source custody changed',
  preparationStartedAt:'2026-11-11T17:00:00Z',completedAt:'2026-11-11T17:00:01Z',closureConfirmed:false};
 files.set(file,{...interrupted,parentCustodyReference:'unattached-parent'});
 assert.equal((await service.getExternalNodeReceipt(second.id,{...owner,authorizationId:grant.id})).closureConfirmed,false);
 files.set(file,interrupted);
 const recovered=await service.getExternalNodeReceipt(second.id,{...owner,authorizationId:grant.id});
 assert.equal(recovered.status,'failed');
 assert.equal(recovered.closureConfirmed,true);
 assert.equal(recovered.executionStarted,false);
});
test('receipt polling survives re-saving the same binding and rejects a changed authorization', async () => {
 const binding = { authorizationId: '33333333-3333-4333-8333-333333333333', sourceDeviceId: source, targetDeviceId: target,
  sourcePipelineId: 'pipeline-fixture', nodeKey: 'ios/build', scopeKind: 'owner-account', ownerId: 'owner', actorEmail: email,
  sourceKeyFingerprint: fp(a.publicKey), targetKeyFingerprint: fp(b.publicKey), createdAt: '2026-11-11T16:00:00Z' };
 const admission = { authorizationId: binding.authorizationId, pipelineId: binding.sourcePipelineId,
  nodeKey: binding.nodeKey, kind: 'command', command: 'build:ios' };
 const id = '44444444-4444-4444-8444-444444444444';
 let current = { ...binding, createdAt: '2026-11-11T17:00:00Z' };
 let receiptReads = 0;
 const mocks = { '../devices/installed-device-employee': {}, '../devices/private-employee-tools': {},
  '../../config/remote-config': { getPublicApiBaseUrl: () => 'https://example.invalid' },
  'tsyringe': { container: { resolve: () => ({}) } }, '@aglit-ai/types/employee-task-delegation': {},
  '@aglit-ai/types/pipeline-native-execution': { parsePipelineNativeAdmission() {} }, './file-storage-manager': {},
  '@aglit-ai/runtime-api/node/conversations/session-config-utils': { getLocalSessionDeviceId: () => source },
  '../remote/notification-session-scope': {},
  './native-pipeline-owner-scope': { ownerPipelineEmployeeId: () => 'fixture', resolveOwnerPipelineEndpoints: async () =>
   ({ ownerId: 'owner', email, keys: new Map([[source, pub(a.publicKey)], [target, pub(b.publicKey)]]) }) },
  '@aglit-ai/crypto/managed-device-request': { readManagedDeviceIdentity: () => ({ keyFingerprint: fp(a.publicKey) }),
   signedManagedDeviceRequest: async ({ path }) => {
   if (path.endsWith('/logs')) return { available: false, complete: true, truncated: false, chunks: [] };
   receiptReads++;
   return { ...admission, id, sourceDeviceId: source, targetDeviceId: target, status: 'succeeded',
    closureConfirmed: true, exitCode: 0, completedAt: '2026-11-11T16:30:00Z' };
  } },
 };
 const { createNativePipelineExecutionAdapter } = load('packages/desktop-app/api/src/services/core/native-pipeline-execution-adapter.ts', mocks);
 const adapter = createNativePipelineExecutionAdapter({ resolveBinding: async () => current });
 const attempt = { ...admission, binding, receiptId: id, platform: 'darwin' };
 assert.equal((await adapter.poll(attempt)).status, 'succeeded');
 for (const change of [{ authorizationId: id }, { targetDeviceId: source }, { targetKeyFingerprint: fp(a.publicKey) }]) {
  current = { ...current, ...change };
  await assert.rejects(adapter.poll(attempt), /authorization changed/);
  current = { ...binding };
 }
 assert.equal(receiptReads, 1);
});
test('owner endpoints require personal membership and matching current enrolled RSA fingerprints',()=>{const {ownerPipelineKeys}=load('packages/desktop-app/api/src/services/core/native-pipeline-owner-scope.ts',helperMocks);const value=fixtures();assert.equal(ownerPipelineKeys(value.membership,value.catalog,email,[source,target]).size,2);for(const mutate of [v=>v.membership.devices.pop(),v=>v.membership.devices[0].shared=true,v=>v.membership.devices[0].enabled=false,v=>delete v.membership.devices[0].enabled,v=>v.membership.devices[0].registrationType='shared',v=>v.membership.devices[0].localOnly=true,v=>v.catalog.devices[0].identityFingerprint='a'.repeat(64),v=>v.catalog.devices[0].enabled=false,v=>delete v.catalog.devices[0].enabled,v=>v.catalog.authenticatedEmail='other@example.invalid',v=>v.catalog.devices.push(v.catalog.devices[0])]){const v=fixtures();mutate(v);assert.throws(()=>ownerPipelineKeys(v.membership,v.catalog,email,[source,target]));}});
test('public native request parser rejects mixed scope and unknown fields before effects',()=>{const parser=load('packages/types/src/pipeline-native-execution.ts');const binding={sourcePipelineId:'pipeline-fixture',targetDeviceId:target,platform:'darwin',authorizationId:crypto.randomUUID(),scopeKind:'owner-account',nodeKey:'ios/build'};assert.equal(parser.parsePipelineNativeBindingRequest(binding),binding);for(const extra of [{workspaceId:'fake'},{ownerId:'claimed'},{role:'owner'},{nodeKey:'../build'},{scopeKind:'unknown'}])assert.throws(()=>parser.parsePipelineNativeBindingRequest({...binding,...extra}));assert.throws(()=>parser.parsePipelineNativeAuthorizationRequest({sourceDeviceId:source,sourcePipelineId:'pipeline-fixture',repositoryUrl:'https://example.invalid/repo.git',branch:'master',configPath:'.aglit/pipelines.yaml',ownerId:'claim'}));});
test('real external service routes two darwin nodes separately and denies scope substitution',async()=>{const {createExternalNodeService}=require('../../../pipeline-app/src/device-pipeline-external.cjs');const files=new Map();const pipeline={nodes:[{key:'ios/build',platform:'darwin'},{key:'android/build',platform:'darwin'}]};const service=createExternalNodeService({stateRoot:'/fixture',read:(f,fallback)=>files.get(f)??fallback,atomic:(f,v)=>files.set(f,structuredClone(v)),getPipeline:()=>pipeline,validateRepositoryUrl(){},validateBranch:()=>true,repositoryIdentity:v=>v},{});const base={sourcePipelineId:'pipeline-fixture',sourceDeviceId:source,targetDeviceId:target,platform:'darwin',authorizationId:crypto.randomUUID(),scopeKind:'owner-account',ownerId:'real-owner',sourceKeyFingerprint:fp(a.publicKey),targetKeyFingerprint:fp(b.publicKey),actorEmail:email};service.setNativeBinding({...base,nodeKey:'ios/build'});const second={...base,targetDeviceId:'33333333-3333-4333-8333-333333333333',nodeKey:'android/build'};service.setNativeBinding(second);assert.equal(service.getNativeBinding(base.sourcePipelineId,'darwin','ios/build').targetDeviceId,target);assert.equal(service.getNativeBinding(base.sourcePipelineId,'darwin','android/build').targetDeviceId,second.targetDeviceId);assert.equal(service.getNativeBinding(base.sourcePipelineId,'darwin','missing'),null);assert.throws(()=>service.setNativeBinding({...base,nodeKey:'unknown'}));assert.throws(()=>service.setNativeBinding({...base,nodeKey:'ios/build',workspaceId:'fake'}));const grant=await service.createNativeAuthorization({sourceDeviceId:source,targetDeviceId:target,sourcePipelineId:base.sourcePipelineId,repositoryUrl:'https://example.invalid/repo.git',branch:'master',configPath:'.aglit/pipelines.yaml',scopeKind:'owner-account',ownerId:'real-owner',sourceKeyFingerprint:base.sourceKeyFingerprint,targetKeyFingerprint:base.targetKeyFingerprint,actorEmail:email});const admission={authorizationId:grant.id,pipelineId:base.sourcePipelineId,runId:crypto.randomUUID(),sourceAttemptId:crypto.randomUUID(),nodeKey:'ios/build',sourceCommit:'a'.repeat(40),configRevision:'b'.repeat(64),kind:'command',command:'build',scriptSha256:'c'.repeat(64)};const verified={sourceDeviceId:source,targetDeviceId:target,scopeKind:'owner-account',ownerId:'real-owner',sourceKeyFingerprint:base.sourceKeyFingerprint,targetKeyFingerprint:base.targetKeyFingerprint};assert.equal((await service.admitExternalNode(admission,verified)).status,'preparing');await assert.rejects(service.admitExternalNode({...admission,sourceAttemptId:crypto.randomUUID()},{...verified,ownerId:'other'}));await assert.rejects(service.admitExternalNode({...admission,sourceAttemptId:crypto.randomUUID()},{...verified,targetKeyFingerprint:'0'.repeat(64)}));});
test('execution adapter explicitly routes same-platform node bindings without employee impersonation',async()=>{const mocks={'../devices/installed-device-employee':{},'../devices/private-employee-tools':{},'../../config/remote-config':{getPublicApiBaseUrl:()=> 'https://example.invalid'},'tsyringe':{container:{}},'@aglit-ai/types/employee-task-delegation':{},'@aglit-ai/types/pipeline-native-execution':{},'@aglit-ai/crypto/managed-device-request':{},'./file-storage-manager':{},'../remote/notification-session-scope':{},'@aglit-ai/runtime-api/node/conversations/session-config-utils':{getLocalSessionDeviceId:()=>source},'./native-pipeline-owner-scope':{}};const {createNativePipelineExecutionAdapter}=load('packages/desktop-app/api/src/services/core/native-pipeline-execution-adapter.ts',mocks);const selected=[];const adapter=createNativePipelineExecutionAdapter({resolveBinding:async value=>{selected.push(value);return value.nodeKey==='ios/build'?{sourcePipelineId:value.pipelineId,nodeKey:value.nodeKey,targetDeviceId:target}:null;}});assert.equal(await adapter.requiresRemote({pipelineId:'pipeline-fixture',node:{key:'ios/build',platform:'darwin'}}),true);assert.equal(await adapter.requiresRemote({pipelineId:'pipeline-fixture',node:{key:'android/build',platform:'darwin'}}),false);assert.equal(selected[0].nodeKey,'ios/build');});
test('actual RSA signed sealed owner channel authenticates exact custody and rejects tampering or rotation',async()=>{
 const frame=load('packages/crypto/src/remote-channel-binding.ts');
 const sealed=load('packages/crypto/src/sealed-managed-device.ts',{'./remote-channel-binding':frame});
 const signing=load('packages/crypto/src/managed-device-request.ts',{'./sealed-managed-device':sealed});
 const verify=load('packages/public-api/src/worker/third-party-api/device-signature-auth.ts',{'../computer-identity':{}});
 const parser=load('packages/types/src/pipeline-native-execution.ts');let currentKeys=new Map([[source,pub(a.publicKey)],[target,pub(b.publicKey)]]);let encryptedResponses=0,enableAnywhereAccess=true;
 const SystemSettingsService=class {};
 const middleware=load('packages/desktop-app/api/src/middleware/native-pipeline-channel-auth.ts',{
  'node:fs':{promises:{readFile:async()=>b.privateKey.export({type:'pkcs8',format:'pem'})}},tsyringe:{container:{resolve:service=>service===SystemSettingsService?{isAnywhereAccessEnabled:async()=>enableAnywhereAccess}:{userDataPath:'/fixture'}}},
  '../services/system-settings-service':{SystemSettingsService},
  '@aglit-ai/types/employee-task-delegation':{},'@aglit-ai/types/pipeline-native-execution':parser,'@aglit-ai/crypto/managed-device-request':sealed,
  '../services/core/file-storage-manager':{},'../services/remote/notification-session-scope':{},
  '@aglit-ai/runtime-api/node/conversations/session-config-utils':{getLocalSessionDeviceId:()=>target},
  './remote-channel-principal':{prepareRemoteChannelResponse:()=>{encryptedResponses++;},admitPreparedRemoteChannel(){}},
  '../services/core/native-pipeline-owner-scope':{resolveOwnerPipelineEndpoints:async()=>({ownerId:'real-owner',email,keys:currentKeys}),ownerPipelineEmployeeId:id=>'pipeline-device:'+id},
  '../../../../public-api/src/worker/third-party-api/device-signature-auth':verify,
 });
 const route='/remote-access/api/pipelines/native/admissions';
 const payload={authorizationId:crypto.randomUUID(),pipelineId:'pipeline-fixture',runId:crypto.randomUUID(),sourceAttemptId:crypto.randomUUID(),nodeKey:'ios/build',sourceCommit:'a'.repeat(40),configRevision:'b'.repeat(64),kind:'command',command:'build',scriptSha256:'c'.repeat(64)};
 const make=(changeEnvelope,changePayload)=>{const value=sealed.sealManagedDeviceEnvelope(changePayload?changePayload({...payload}):payload,pub(b.publicKey),{sourceDeviceId:source,targetDeviceId:target,employeeId:'pipeline-device:'+target,method:'POST',path:route});const body=value.envelope; if(changeEnvelope)changeEnvelope(body);const headers=signing.createManagedDeviceRequestHeaders({method:'POST',signedPath:route,deviceId:source,privateKey:a.privateKey.export({type:'pkcs8',format:'pem'}),bodySha256:crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex')});return {method:'POST',originalUrl:route,url:route,headers,body};};
 const response=()=>({statusCode:200,status(code){this.statusCode=code;return this;},json(value){this.value=value;return this;}});
 const req=make(),res=response();assert.equal(await middleware.authenticateNativePipelineChannel(req,res),true);assert.equal(res.statusCode,200,JSON.stringify(res.value));assert.equal(middleware.getAuthenticatedNativePipelineRequest(req).payload.nodeKey,'ios/build');assert.equal(middleware.getAuthenticatedNativePipelineRequest(req).ownerId,'real-owner');assert.equal(encryptedResponses,1);
 enableAnywhereAccess=false; const disabled=response(); await middleware.authenticateNativePipelineChannel(make(),disabled); assert.equal(disabled.statusCode,403); enableAnywhereAccess=true;
 for(const request of [make(e=>e.targetDeviceId=source),make(e=>e.ciphertext=e.ciphertext.slice(0,-2)+'AA'),make(null,p=>({...p,unexpected:'claim'}))]){const denied=response();await middleware.authenticateNativePipelineChannel(request,denied);assert.ok(denied.statusCode>=400);assert.equal(middleware.getAuthenticatedNativePipelineRequest(request),undefined);}
 const badsig=make();badsig.headers['x-aglit-request-signature']='invalid';const denied=response();await middleware.authenticateNativePipelineChannel(badsig,denied);assert.equal(denied.statusCode,403);
 const grant={sourceDeviceId:source,targetDeviceId:target,scopeKind:'owner-account',ownerId:'real-owner',sourceKeyFingerprint:fp(a.publicKey),targetKeyFingerprint:fp(b.publicKey),actorEmail:email};await middleware.revalidateNativePipelineAuthorization(grant);await assert.rejects(middleware.revalidateNativePipelineAuthorization({...grant,ownerId:'claimed-owner'}));currentKeys=new Map([[source,pub(pair().publicKey)],[target,pub(b.publicKey)]]);await assert.rejects(middleware.revalidateNativePipelineAuthorization(grant));
});
test('owner inventory refresh rechecks OAuth session and denies account switches during network access',async()=>{const saved=process.argv.includes('--computer-use');if(!saved)process.argv.push('--computer-use');const previous=[process.env.AGLIT_MANAGED_DEVICE,process.env.AGLIT_LOCAL_GUEST];delete process.env.AGLIT_MANAGED_DEVICE;delete process.env.AGLIT_LOCAL_GUEST;try{for(const switched of [false,true]){let reads=0;const value=fixtures();const helper=load('packages/desktop-app/api/src/services/core/native-pipeline-owner-scope.ts',{'../provider/user-model-connections':{currentModelOwner:async()=>({ownerId:switched&&reads++?'other':'owner',email,sessionId:'session',token:'fixture'})},'../../utils/public-api-client':{createDesktopPublicApiClient:()=>({resolveUrl:()=> 'https://example.invalid/users/me/devices'}),createBearerAuthHeaders:token=>({Authorization:'Bearer '+token})},'../../config/remote-config':{getAppBaseUrl:()=> 'https://example.invalid'},fetch:async url=>new Response(JSON.stringify(url.includes('/users/me/devices')?value.membership:value.catalog),{status:200})});const run=helper.resolveOwnerPipelineEndpoints({},[source,target]);if(switched)await assert.rejects(run,/account changed/);else assert.equal((await run).keys.size,2);}}finally{if(!saved)process.argv.splice(process.argv.lastIndexOf('--computer-use'),1);for(const [index,key]of ['AGLIT_MANAGED_DEVICE','AGLIT_LOCAL_GUEST'].entries()){if(previous[index]===undefined)delete process.env[key];else process.env[key]=previous[index];}}});
test('canary plans use device Pipeline agents while preserving physical targets, instructions and independent grants',async()=>{
 const {compilePipelineConfig}=require('../../../pipeline-app/scripts/package-pipeline-definition.cjs');const yaml=require('../../../../scripts/sync/types-tooling.cjs').load('yaml');
 const cases=[['desktop-app',['miki','joe']],['mobile-app',['ios','android']]];
 for(const [pkg,targets] of cases){const raw=fs.readFileSync(path.join(root,'packages',pkg,'.aglit/pipelines.yaml'),'utf8');const current=compilePipelineConfig(yaml.parse(raw));const journeys=current.nodes.filter(n=>n.key.endsWith('/canary-journeys'));assert.deepEqual(journeys.map(n=>n.acceptance.target),targets);assert.equal(journeys.length,2);for(const node of journeys){assert.equal(node.employeeId,undefined);assert.equal(node.platform,'darwin');assert.ok(node.acceptance.candidate);assert.ok(current.nodes.some(previous=>previous.key===(node.branch?node.branch+'/':'')+node.acceptance.candidate&&previous.command));assert.ok(node.agent.includes('native candidate predecessor'));assert.ok(node.agent.includes('aglit-canary-acceptance-v2'));}
  // Recreate only the removed legacy EXECUTOR selector. No physical target,
  // acceptance report or instruction changes are permitted by this comparison.
  const oldConfig=yaml.parse(raw);function restore(stages){for(const stage of stages){if(stage.parallel){for(const branch of Object.values(stage.parallel))restore(branch);continue;}for(const workflow of stage.workflows||[])if(workflow.id==='canary-journeys')workflow.runner.employeeId='employee-6274c588cc041450';}}restore(oldConfig.stages);const old=compilePipelineConfig(oldConfig);for(const node of old.nodes)if(node.key.endsWith('/canary-journeys'))delete node.employeeId;assert.deepEqual(old.nodes,current.nodes);
 }
 const mocks={'../devices/installed-device-employee':{},'../devices/private-employee-tools':{},'../../config/remote-config':{getPublicApiBaseUrl:()=> 'https://example.invalid'},'tsyringe':{container:{resolve:()=>({})}},'@aglit-ai/types/employee-task-delegation':{},'@aglit-ai/types/pipeline-native-execution':{},'@aglit-ai/crypto/managed-device-request':{},'./file-storage-manager':{},'../remote/notification-session-scope':{},'@aglit-ai/runtime-api/node/conversations/session-config-utils':{getLocalSessionDeviceId:()=>source},'./native-pipeline-owner-scope':{}};
 const {createNativePipelineExecutionAdapter}=load('packages/desktop-app/api/src/services/core/native-pipeline-execution-adapter.ts',mocks);const adapter=createNativePipelineExecutionAdapter({resolveBinding:async value=>({sourcePipelineId:value.pipelineId,nodeKey:value.nodeKey,targetDeviceId:target,scopeKind:'owner-account'})});
 await assert.rejects(adapter.requiresRemote({pipelineId:'pipeline-fixture',node:{key:'mac/canary-journeys',platform:'darwin',employeeId:'employee-6274c588cc041450'}}),/key-bound pipeline workspace unavailable/);
 assert.equal(await adapter.requiresRemote({pipelineId:'pipeline-fixture',node:{key:'mac/canary-journeys',platform:'darwin'}}),true);
});
