import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as crypto from 'node:crypto';
import { stripTypeScriptTypes } from 'node:module';
import { Readable } from 'node:stream';
import test from 'node:test';
import { StringDecoder } from 'node:string_decoder';

// Actual middleware, strict parsers, signature verifier and sealed crypto; service storage is synthetic.
function loadSource(relative, dependencies, names) {
  const source = stripTypeScriptTypes(readFileSync(new URL(relative, import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];\s*/gm, '')
    .replace(/^export\s*\{[\s\S]*?\}\s*(?:from\s+['"][^'"]+['"])?;\s*/gm, '')
    .replace(/\bexport\s+(?=(?:async\s+)?(?:const|function|class))/g, '');
  return new Function(...Object.keys(dependencies), `${source}\nreturn {${names.join(',')}};`)(...Object.values(dependencies));
}
const {createEncryptedSseEncoder}=loadSource('../routers/remote-sse-encryption.ts',{StringDecoder},['createEncryptedSseEncoder']);
const principal=loadSource('./remote-channel-principal.ts',{createEncryptedSseEncoder},['prepareRemoteChannelResponse','admitPreparedRemoteChannel','getAuthenticatedRemoteChannel']);
const binding=loadSource('../../../../crypto/src/remote-channel-binding.ts',{},['createRemoteFrameEncoder','createRemoteFrameDecoder']);
const sealed = loadSource('../../../../crypto/src/sealed-managed-device.ts', {...binding,constants:crypto.constants,createCipheriv:crypto.createCipheriv,createDecipheriv:crypto.createDecipheriv,createHash:crypto.createHash,createPublicKey:crypto.createPublicKey,hkdfSync:crypto.hkdfSync,privateDecrypt:crypto.privateDecrypt,publicEncrypt:crypto.publicEncrypt,randomBytes:crypto.randomBytes,randomUUID:crypto.randomUUID,Buffer},
  ['sealManagedDeviceEnvelope','openManagedDeviceEnvelope','parseManagedDeviceEnvelope','managedDeviceEncryptedByteCount']);
const contractNames = ['employeeTeamPublicKeys','parseEmployeeCapacityRequest','parseEmployeeTaskRequest','parseEmployeeTaskDiscoveryRequest','parseEmployeeTaskContinuationRequest','parseEmployeeFileTransferManifest','resolveEmployeeDelegationAssignments'];
const contract = loadSource('../../../../types/src/employee-task-delegation.ts', {}, contractNames);
const signature = loadSource('../../../../public-api/src/worker/third-party-api/device-signature-auth.ts', {
  crypto:crypto.webcrypto, managedDeviceRegistryRaw:[],normalizeManagedDeviceRegistry:()=>[],
}, ['verifyThirdPartyDeviceRequest','buildCanonicalThirdPartyDeviceRequest']);
const keys = () => crypto.generateKeyPairSync('rsa', {modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
const sourceKeys = keys(), targetKeys = keys();
const sourceId='source-device', targetId='target-device', agentId='employee-agent';
const assignments=[{employeeId:'manager',agentId:'manager-agent',primaryLaptopDeviceId:sourceId,primaryLaptopPublicKey:sourceKeys.publicKey},{employeeId:'employee',agentId,primaryLaptopDeviceId:targetId,primaryLaptopPublicKey:targetKeys.publicKey}];
const baseScope={version:1,managerEmployeeId:'manager',employeeId:'employee',sourceDeviceId:sourceId,targetDeviceId:targetId,agentId,requestId:'private-request'};
const capacity=()=>({method:'employee/capacity',delegation:{...baseScope}});
const postPath=`/remote-access/api/agents/${agentId}/tools/execute`;
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
function response(){return {statusCode:200,headersSent:false,writableEnded:false,destroyed:false,body:null,headers:{},status(code){this.statusCode=code;return this;},setHeader(name,value){this.headers[name]=value;},json(value){this.body=value;this.headersSent=true;this.writableEnded=true;return this;},send(value){return this.json(value);},write(){return true;},end(){this.writableEnded=true;return this;},getHeader(name){return this.headers[name];},removeHeader(name){delete this.headers[name];},destroy(){this.destroyed=true;}};}
function fixture({responseFails=false}={}){
  const authenticated=new WeakSet(), claims=new Set(); let keyReads=0, published=null;
  const storage={userDataPath:'/synthetic'};
  const fs={readFile:async()=>{keyReads++;return targetKeys.privateKey;},mkdir:async()=>{},writeFile:async(file)=>{if(claims.has(file))throw Object.assign(Error('exists'),{code:'EEXIST'});claims.add(file);}};
  const FileStorageManager=Symbol(),TaskService=Symbol();
  const tasks={getTaskForLifecycle:async()=>({sequence:{tool:{config:{metadata:{employeeTaskDelegation:{private:'continuation details'}}}}}}),listTaskRuns:async()=>[{id:'run',sessionId:'session'}]};
  const deps={...contract,...sealed,...principal,Buffer,createHash:crypto.createHash,createPublicKey:crypto.createPublicKey,path,fs,authenticated,FileStorageManager,TaskService,
    container:{resolve:token=>token===FileStorageManager?storage:tasks},
    require:()=>({verifyThirdPartyDeviceRequest:signature.verifyThirdPartyDeviceRequest}),
    resolveWorkspaceScope:async()=>({workspaceId:'team'}),getManagedWorkspaceDeviceAssignments:async()=>assignments,
    validateGeneratedToolInput:()=>({ok:true}),assertEmployeeTaskBinding:()=>{},authorizeEmployeeFileTransfer:async()=>{},
    console:{warn(){}},
  };
  if(responseFails)deps.openManagedDeviceEnvelope=(...args)=>({...sealed.openManagedDeviceEnvelope(...args),response(){throw Error('failure');}});
  const {authenticateEmployeeTaskDelegation:authenticate}=loadSource('./employee-task-delegation-auth.ts',deps,['authenticateEmployeeTaskDelegation']);
  const {createEmployeeSessionAssetUploadHandler}=loadSource('../routers/employee-session-asset-upload.ts',{
    fs,path,managedDeviceEncryptedByteCount:sealed.managedDeviceEncryptedByteCount,hasAuthenticatedEmployeeDelegation:req=>authenticated.has(req),
    validateEmployeeTransferDestination:async()=>'/synthetic/agents/employee-agent/sessions/target-session',getManagedWorkspaceDeviceAssignments:async()=>assignments,requireConfiguredTeamId:async()=>'team',
    publishVerifiedSessionAsset:async options=>{const bytes=[];for await(const data of options.stream)bytes.push(data);const payload=Buffer.concat(bytes);assert.equal(hash(payload),options.sha256);published=payload;return {filePath:'/synthetic/transfers/result',byteCount:payload.length,sha256:hash(payload)};},
  },['createEmployeeSessionAssetUploadHandler']);
  return {authenticate,authenticated,keyReads:()=>keyReads,published:()=>published,upload:createEmployeeSessionAssetUploadHandler(storage)};
}
function request(payload, {method='POST',route=postPath,envelopeOverrides={},rawBody,wire=[]}={}){
  const client=sealed.sealManagedDeviceEnvelope(payload,targetKeys.publicKey,{sourceDeviceId:sourceId,targetDeviceId:targetId,agentId,method,path:route,...envelopeOverrides});
  const raw=rawBody??JSON.stringify(client.envelope),timestamp=new Date().toISOString(),nonce=crypto.randomUUID();
  const canonical=signature.buildCanonicalThirdPartyDeviceRequest({method,path:route,timestamp,nonce,deviceId:sourceId,bodySha256:hash(raw)});
  const req=Readable.from(wire);Object.assign(req,{method,originalUrl:route,url:route,body:method==='PUT'?undefined:JSON.parse(raw),headers:{'x-aglit-device-id':sourceId,'x-aglit-request-timestamp':timestamp,'x-aglit-request-nonce':nonce,'x-aglit-signed-path':route,'x-aglit-body-sha256':hash(raw),'x-aglit-request-signature':crypto.sign('sha256',Buffer.from(canonical),sourceKeys.privateKey).toString('base64'),'x-aglit-signature-version':method==='PUT'?'asset-v1':'v1'},params:{}});
  if(method==='PUT'){req.headers['x-aglit-employee-file-manifest']=Buffer.from(raw).toString('base64url');req.headers['content-type']='application/octet-stream';}
  return {req,client};
}

test('signed sealed capacity installs principal and encrypts its reply; replay remains encrypted',async()=>{
  const f=fixture(),{req,client}=request(capacity()),res=response();
  assert.equal(await f.authenticate(req,res),true);assert.equal(f.authenticated.has(req),true);assert.deepEqual(req.body,capacity());
  res.json({private:'capacity result'});assert.ok(!JSON.stringify(res.body).includes('capacity result'));assert.deepEqual(client.openResponse(res.body,200),{private:'capacity result'});
  const repeated=request(capacity()),denied=response();await f.authenticate(repeated.req,denied);
  assert.equal(denied.statusCode,409);assert.equal(f.authenticated.has(repeated.req),false);assert.match(repeated.client.openResponse(denied.body,409).error,/consumed/);
});
test('plaintext legacy and forged relay/device claims cannot install principal or open local key',async()=>{
  const f=fixture(),plain=request(capacity(),{rawBody:JSON.stringify(capacity())}),res=response();await f.authenticate(plain.req,res);assert.equal(res.statusCode,403);assert.equal(f.keyReads(),0);
  const forged=fixture(),sealedRequest=request(capacity()),denied=response();sealedRequest.req.headers['x-aglit-request-signature']=crypto.randomBytes(256).toString('base64');await forged.authenticate(sealedRequest.req,denied);assert.equal(denied.statusCode,401);assert.equal(forged.keyReads(),0);assert.equal(forged.authenticated.has(sealedRequest.req),false);
});
test('decrypted source/destination scope must match outer signed routing, with encrypted failure',async()=>{
  const f=fixture(),{req,client}=request({...capacity(),delegation:{...baseScope,sourceDeviceId:'other-device'}}),res=response();await f.authenticate(req,res);
  assert.equal(res.statusCode,403);assert.equal(f.authenticated.has(req),false);assert.match(client.openResponse(res.body,403).error,/direction mismatch/);
});
test('continuation encrypts its immediate answer; failed encryption never advances worker gate',async()=>{
  const continuation={method:'employee/continuation',continuation:{...baseScope,managerSessionId:'manager-session',employeeTaskId:'task',employeeRunId:'run',employeeSessionId:'session'}};
  const f=fixture(),{req,client}=request(continuation),res=response();await f.authenticate(req,res);
  assert.equal(res.writableEnded,true);assert.deepEqual(client.openResponse(res.body,200),{result:{delegation:{private:'continuation details'}}});
  const failed=fixture({responseFails:true}),nextRequest=request(continuation),closed=response();let next=false;
  const {createRemoteWorkerApiGate}=loadSource('../routers/remote-worker-api-gate.ts',{authenticateManagedDeviceChannel:failed.authenticate},['createRemoteWorkerApiGate']);
  await createRemoteWorkerApiGate(()=>{throw Error('worker should not run');})(nextRequest.req,closed,()=>{next=true;});
  assert.equal(closed.destroyed,true);assert.equal(closed.body,null);assert.equal(next,false);
});
test('file receiver binds opaque route and publishes only authenticated decrypted bytes',async()=>{
  const bytes=Buffer.from('private employee file'),requestId='file-request';
  const manifest={version:1,delegation:{...baseScope,originSessionId:'origin',employeeTaskId:'task',requestId},direction:'to_employee',sourceSessionId:'source-session',targetAgentId:agentId,targetSessionId:'target-session',targetTaskId:'task',assetPath:`transfers/${requestId}/private.txt`,byteCount:bytes.length,sha256:hash(bytes)};
  const route=`/remote-access/api/session-assets/${agentId}/target-session/e2ee/${crypto.randomUUID()}`;
  const {req,client}=request(manifest,{method:'PUT',route});const encrypted=[];for await(const chunk of client.encryptStream(Readable.from([bytes]),bytes.length))encrypted.push(chunk);
  const encryptedReq=Readable.from(encrypted);Object.assign(encryptedReq,{method:req.method,originalUrl:req.originalUrl,url:req.url,body:req.body,headers:req.headers,params:{agentId,sessionId:'target-session',assetPath:route.split('/').slice(-2)}});
  encryptedReq.headers['content-length']=String(Buffer.concat(encrypted).length);
  assert.equal(Number(encryptedReq.headers['content-length']),sealed.managedDeviceEncryptedByteCount(bytes.length));
  assert.ok(!JSON.stringify(encryptedReq.headers).includes('private.txt'));
  const f=fixture(),res=response();await f.authenticate(encryptedReq,res);assert.equal(f.authenticated.has(encryptedReq),true);await f.upload(encryptedReq,res);
  assert.deepEqual(f.published(),bytes);assert.equal(res.statusCode,201);assert.equal(client.openResponse(res.body,201).assetPath,manifest.assetPath);
});

test('tampered encrypted file never publishes and returns authenticated failure',async()=>{
  const bytes=Buffer.from('private employee file'),requestId='tamper-request';
  const manifest={version:1,delegation:{...baseScope,originSessionId:'origin',employeeTaskId:'task',requestId},direction:'to_employee',sourceSessionId:'source-session',targetAgentId:agentId,targetSessionId:'target-session',targetTaskId:'task',assetPath:`transfers/${requestId}/private.txt`,byteCount:bytes.length,sha256:hash(bytes)};
  const route=`/remote-access/api/session-assets/${agentId}/target-session/e2ee/${crypto.randomUUID()}`;
  const {req,client}=request(manifest,{method:'PUT',route}),chunks=[];
  for await(const chunk of client.encryptStream(Readable.from([bytes]),bytes.length))chunks.push(chunk);
  chunks[0][5]^=1;
  const stream=Readable.from(chunks);Object.assign(stream,{method:req.method,originalUrl:req.originalUrl,url:req.url,body:req.body,headers:req.headers,params:{agentId,sessionId:'target-session',assetPath:route.split('/').slice(-2)}});
  const f=fixture(),res=response();await f.authenticate(stream,res);assert.equal(f.authenticated.has(stream),true);await f.upload(stream,res);
  assert.equal(f.published(),null);assert.equal(res.statusCode,400);assert.match(client.openResponse(res.body,400).error,/no asset published/);
});
test('wrong opaque target session is rejected before receiving file bytes',async()=>{
  const bytes=Buffer.from('x'),manifest={version:1,delegation:{...baseScope,originSessionId:'origin',employeeTaskId:'task'},direction:'to_employee',sourceSessionId:'source-session',targetAgentId:agentId,targetSessionId:'target-session',targetTaskId:'task',assetPath:`transfers/${baseScope.requestId}/secret.txt`,byteCount:1,sha256:hash(bytes)};
  const route=`/remote-access/api/session-assets/${agentId}/other-session/e2ee/${crypto.randomUUID()}`;
  const {req,client}=request(manifest,{method:'PUT',route}),f=fixture(),res=response();await f.authenticate(req,res);
  assert.equal(f.authenticated.has(req),false);assert.equal(res.statusCode,403);assert.match(client.openResponse(res.body,403).error,/file scope/);
});
