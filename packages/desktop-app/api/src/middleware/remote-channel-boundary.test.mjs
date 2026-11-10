import assert from 'node:assert/strict';
import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { Duplex } from 'node:stream';
import { IncomingMessage, ServerResponse } from 'node:http';
import test from 'node:test';
const require=createRequire(import.meta.url),express=require('express');
function load(path,deps,names){const source=stripTypeScriptTypes(readFileSync(new URL(path,import.meta.url),'utf8')).replace(/^import[\s\S]*?from\s+['"][^'"]+['"];\s*/gm,'').replace(/\bexport\s+(?=(?:async\s+)?(?:const|function|class))/g,'');return new Function(...Object.keys(deps),`${source};return {${names}};`)(...Object.values(deps));}
const channels=new WeakSet();let contentCalls=0;
const {requireAuthenticatedRemoteChannel}=load('./remote-channel-admission.ts',{
 getAuthenticatedRemoteChannel:req=>channels.has(req)?{kind:'viewer'}:undefined,
 authenticateTeamEnrollmentBroadcast:async()=>false,
 authenticateNativePipelineChannel:async()=>false,
 authenticateAccountFolderExchange:async()=>false,
 requireTwoFactorSession:async(req,res,next)=>{if(req.headers['x-test-proof']==='valid'){channels.add(req);next();}else res.status(401).json({error:'channel_required'});},
},'requireAuthenticatedRemoteChannel');
const {mountRemoteChannelBoundary}=load('./remote-channel-boundary.ts',{Router:express.Router,requireAuthenticatedRemoteChannel},'mountRemoteChannelBoundary');
const {createRemoteAccessBootstrapRouter}=load('../routers/remote-access-bootstrap-router.ts',{Router:express.Router},'createRemoteAccessBootstrapRouter');
const next=(_req,_res,next)=>next();
function appGraph(){
 const app=express(),bootstrapRouter=createRemoteAccessBootstrapRouter({resolveContext:next,decryptBody:next,createSession:(_req,res)=>res.json({bootstrap:'post'}),getState:(_req,res)=>res.json({bootstrap:'get'})});
 const requireRemoteWorkerIdentity=next,remoteAccessSecurity=next,REMOTE_ACCESS_API_PREFIX='/remote-access/api';
 const encryptedNotificationAssetHandler=(_req,res)=>res.json({ciphertext:'already-sealed'}),sendRemoteAccessHealth=(_req,res)=>res.json({status:'ok'});
 // Execute the real server's registration block: coverage cannot silently move the gate
 // to a route-local copy while leaving earlier workspace/snapshot handlers exposed.
 const server=readFileSync(new URL('../remote-access-server.ts',import.meta.url),'utf8');
 const registration=server.slice(server.indexOf('  mountRemoteChannelBoundary(app, REMOTE_ACCESS_API_PREFIX'),server.indexOf('  app.post(`${REMOTE_ACCESS_API_PREFIX}/notification-actions`'));
 new Function('app','mountRemoteChannelBoundary','REMOTE_ACCESS_API_PREFIX','requireRemoteWorkerIdentity','bootstrapRouter','encryptedNotificationAssetHandler','sendRemoteAccessHealth','remoteAccessSecurity',stripTypeScriptTypes(registration))(app,mountRemoteChannelBoundary,REMOTE_ACCESS_API_PREFIX,requireRemoteWorkerIdentity,bootstrapRouter,encryptedNotificationAssetHandler,sendRemoteAccessHealth,remoteAccessSecurity);
 const respond=(_req,res)=>{contentCalls++;res.json({private:'content'});};
 const start=server.indexOf('  app.use(`${REMOTE_ACCESS_API_PREFIX}/workspaces`, workspaceRouter);'),end=server.indexOf('  const proxyAgentRoutesToMainServer',start);
 new Function('app','REMOTE_ACCESS_API_PREFIX','workspaceRouter','requireApiKey','getRemoteSnapshot','putRemoteSnapshot',stripTypeScriptTypes(server.slice(start,end)))(app,REMOTE_ACCESS_API_PREFIX,respond,next,respond,respond);
 app.use(respond);return app;
}
function request(app,path,method='GET',headers={}){
 return new Promise((resolve,reject)=>{
  const wire=[];const socket=new Duplex({read(){},write(chunk,_encoding,callback){wire.push(Buffer.from(chunk));callback();}});
  const req=new IncomingMessage(socket);req.url=path;req.method=method;req.headers={host:'test.invalid',...headers};
  const res=new ServerResponse(req);res.assignSocket(socket);
  res.on('finish',()=>{const raw=Buffer.concat(wire).toString();resolve({status:res.statusCode,raw});res.detachSocket(socket);socket.destroy();});res.on('error',reject);
  app.handle(req,res);
 });
}
test('actual Express server prefix registration denies every content path before early and fallback handlers',async()=>{
 const app=appGraph();contentCalls=0;
 for(const prefix of ['/remote-access/api','/api'])for(const path of ['/workspaces/private','/snapshots/device/workspace/chat','/notification-actions','/system/user-settings','/chats/private','/session-assets/agent/session/read','/new-future-route'])for(const method of ['GET','POST','PUT','DELETE']){
  const result=await request(app,prefix+path,method,{'x-aglit-worker-identity-signature':'relay','x-api-key':'key','x-aglit-user-email':'owner','authorization':'Bearer token'});assert.equal(result.status,401,`${method} ${prefix+path}`);assert.ok(!result.raw.includes('private'));
 }
 assert.equal(contentCalls,0);
 const allowed=await request(app,'/remote-access/api/snapshots/device/workspace/chat','GET',{'x-test-proof':'valid'});assert.equal(allowed.status,200);assert.equal(contentCalls,1);
});
test('bootstrap is exact and terminating; future subpaths and method variants cannot inherit exemption',async()=>{
 const app=appGraph();
 assert.equal((await request(app,'/remote-access/api/auth','GET')).status,200);
 assert.equal((await request(app,'/remote-access/api/auth','POST')).status,405);
 assert.equal((await request(app,'/remote-access/api/auth/bootstrap','POST')).status,200);
 for(const method of ['GET','HEAD','PUT','PATCH','DELETE'])assert.equal((await request(app,'/remote-access/api/auth/bootstrap',method)).status,405);
 for(const method of ['HEAD','PUT','PATCH','DELETE'])assert.equal((await request(app,'/remote-access/api/auth',method)).status,405);
 for(const path of ['/remote-access/api/auth/private','/api/auth','/remote-access/api/notification-assets/id/private'])assert.equal((await request(app,path)).status,401);
 assert.equal((await request(app,'/remote-access/api/health?details=true')).raw.includes('"status":"ok"'),true);
 assert.equal((await request(app,'/remote-access/api/notification-assets/id')).raw.includes('already-sealed'),true);
 assert.equal((await request(app,'/remote-access/api/chats/auth','POST')).status,410);
});

test('public health ignores diagnostics requests and contains only readiness',()=>{
 const server=readFileSync(new URL('../remote-access-server.ts',import.meta.url),'utf8');
 const start=server.indexOf('  const sendRemoteAccessHealth ='),end=server.indexOf('  const isLocalRequest =',start);
 for(const readiness of ['ready','pending','failed']){
  const handler=new Function('getCandidateChatEventReadiness',`${stripTypeScriptTypes(server.slice(start,end))};return sendRemoteAccessHealth;`)(()=>readiness);
  const response={statusCode:200,status(value){this.statusCode=value;return this;},json(value){this.body=value;},end(){}};
  handler({method:'GET',query:{details:'true',includeDiagnostics:'1'}},response);
  assert.deepEqual(response.body,{status:readiness==='ready'?'ok':'unavailable'});
 }
});

test('actual loopback alias gate rejects forged host/forwarding claims without local SDK secret',()=>{
 const server=readFileSync(new URL('../remote-access-server.ts',import.meta.url),'utf8');
 const start=server.indexOf('  const isAuthenticatedLoopbackRequest ='),end=server.indexOf('  const getRemoteUserEmail =',start);
 const mount=new Function('isLoopbackRequestHost','hasValidLocalSdkHttpAuthorization',`${stripTypeScriptTypes(server.slice(start,end))};return mountLoopbackOnly;`)(headers=>headers.host==='localhost',headers=>headers['x-local-sdk']==='valid');
 for(const [peer,host,secret,expected] of [['127.0.0.1','localhost',undefined,false],['127.0.0.1','localhost','valid',true],['10.0.0.5','localhost','valid',false],['127.0.0.1','tunnel.invalid','valid',false]]){
  let entered=false;mount(()=>{entered=true;})({socket:{remoteAddress:peer},headers:{host,'x-forwarded-host':'localhost','x-local-sdk':secret}}, {},()=>{});assert.equal(entered,expected);
 }
});


test('the legacy resource resolver skips an admitted sealed Pipeline request only',async()=>{
 const native=new WeakSet();
 const server=readFileSync(new URL('../remote-access-server.ts',import.meta.url),'utf8');
 const start=server.indexOf('  const requireApiKey ='),end=server.indexOf('  const { staticRouter:',start);
 const handler=new Function('getVerifiedRemoteWorkerEmail','getAuthenticatedNativePipelineRequest','isRemoteAccessAuthPath','REMOTE_ACCESS_API_PREFIX','hasRemoteOwnerContext','container','RemoteAccessAssetsServer',
   `${stripTypeScriptTypes(server.slice(start,end))};return requireApiKey;`)(
   ()=>null,req=>native.has(req)?{}:undefined,()=>false,'/remote-access/api',()=>false,
   {resolve:()=>({getInstalledEmployee:async()=>({id:'employee'})})},
   {loadChatResources:async()=>{throw Error('legacy resolver reached');}});
 const admitted={method:'POST',baseUrl:'/remote-access/api',path:'/pipelines/native/receipts',headers:{},resolvedAgent:{employeeId:'employee'}};
 const unverified={...admitted};
 native.add(admitted);
 let continued=0;
 const next=()=>{continued++;};
 const response={statusCode:200,status(code){this.statusCode=code;return this;},json(){}};
 await handler(admitted,response,next);
 assert.equal(continued,1);
 const warn=console.error;
 try {console.error=()=>{};await handler(unverified,response,next);} finally {console.error=warn;}
 assert.equal(response.statusCode,500);
 assert.equal(continued,1);
});


test('the discovered private worker key is scoped behind an explicit account selection',()=>{
 const source=readFileSync(new URL('../utils/remote-worker-identity.ts',import.meta.url),'utf8');
 const start=source.indexOf('let defaultPrivateWorkerIdentityPublicKey:');
 const end=source.indexOf('function verifyPayloadWithWorkerKeys',start);
 let selected={origin:null};
 const {setDefaultPrivateWorkerIdentityPublicKey,remoteWorkerIdentityPublicKeys}=new Function(
   'readAccountServerSelection','createPublicKey','REMOTE_WORKER_IDENTITY_PUBLIC_KEY','WORKER_IDENTITY_PUBLIC_KEY_ENV',
   `${stripTypeScriptTypes(source.slice(start,end)).replace(/\bexport /g,'')};return {setDefaultPrivateWorkerIdentityPublicKey,remoteWorkerIdentityPublicKeys};`
 )(()=>selected,createPublicKey,'hosted-key','AGLIT_TEST_PRIVATE_WORKER_KEY_UNSET');
 assert.deepEqual(remoteWorkerIdentityPublicKeys(),['hosted-key']);
 assert.throws(()=>setDefaultPrivateWorkerIdentityPublicKey('malformed'));
 const {publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
 const key=publicKey.export({format:'der',type:'spki'}).toString('base64');
 setDefaultPrivateWorkerIdentityPublicKey(key);
 assert.deepEqual(remoteWorkerIdentityPublicKeys(),[key]);
 selected={origin:'https://other.example',workerIdentityPublicKey:'explicit-key'};
 assert.deepEqual(remoteWorkerIdentityPublicKeys(),['explicit-key']);
});
