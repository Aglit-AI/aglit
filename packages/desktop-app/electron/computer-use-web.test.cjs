'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-native-web-')),file=path.join(directory,'native.cjs'),server=path.join(directory,'server.cjs');
const build=(input,outfile)=>require('esbuild').buildSync({entryPoints:[input],bundle:true,platform:'node',format:'cjs',outfile,logLevel:'silent'});
build(path.join(__dirname,'computer-use-web.ts'),file);build(path.resolve(__dirname,'../../public-api/src/auth/desktop-web-handoff.ts'),server);
const {openComputerUseWeb,resolveComputerUseWebOrigin,transferComputerUseWebSession}=require(file),api=require(server);
test.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
const pair=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
fs.writeFileSync(path.join(directory,'app-rsa-key.pem'),pair.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
const origin='https://dev.aglit.ai',account={userId:'owner',email:'owner@example.test',headers:{Authorization:'Bearer fixture'}};
function deps(overrides={}){return{profile:directory,origin:()=>origin,account:async()=>account,
 device:async()=>({deviceId:'test-device',ownerId:'owner',enabled:true}),
 sessionTransfer:async()=>({sessionId:'signed-cookie-fixture',csrfToken:'csrf-fixture'}),
 sessions:{computeDeviceFingerprint:()=> 'fixture-fingerprint',ensurePendingChallenge:async()=>({challengeId:'12345678-1234-4234-8234-123456789012'}),
 getPendingChallengesForUser:async()=>[{challengeId:'12345678-1234-4234-8234-123456789012',code:'123456'}]},
 open:async()=>{},...overrides};}
test('native handoff uses original device signature and browser decrypts exact account/pairing material',async()=>{
 const original=global.fetch;let envelope,opened;
 global.fetch=async(url,options)=>{
  assert.equal(String(url),origin+'/api/users/me/web-handoff');assert.equal(options.redirect,'error');
  assert.equal(options.headers.Origin,origin);
  assert.doesNotMatch(options.body,/signed-cookie-fixture|csrf-fixture|123456/);
  const body=JSON.parse(options.body);
  envelope=api.validateWebHandoff(body,origin,pair.publicKey.export({type:'spki',format:'pem'}));
  return Response.json({ticket:'a'.repeat(43),expiresAt:body.expiresAt});
 };
 try{
  const result=await openComputerUseWeb(deps({open:async url=>{opened=new URL(url)}}));
  assert.deepEqual(result,{opened:true,url:'https://console.dev.aglit.ai/desktop?deviceId=test-device'});
  assert.equal(opened.origin,'https://console.dev.aglit.ai');assert.equal(opened.search,'?deviceId=test-device&desktopWeb=1');
  assert.doesNotMatch(opened.href,/signed-cookie-fixture|csrf-fixture|123456|PRIVATE/);
  const key=Buffer.from(new URLSearchParams(opened.hash.slice(1)).get('key'),'base64url');
  const payload=Buffer.from(envelope.ciphertext,'base64url'),decipher=crypto.createDecipheriv('aes-256-gcm',key,Buffer.from(envelope.iv,'base64url'));
  decipher.setAAD(Buffer.from(origin));decipher.setAuthTag(payload.subarray(-16));
  const value=JSON.parse(Buffer.concat([decipher.update(payload.subarray(0,-16)),decipher.final()]));
  assert.equal(value.origin,origin);assert.equal(value.account,account.email);assert.equal(value.code,'123456');
  assert.equal(value.sessionId,'signed-cookie-fixture');assert.equal(value.csrfToken,'csrf-fixture');
  const fingerprint=crypto.createHash('sha256').update(pair.publicKey.export({type:'spki',format:'der'})).digest('hex');
  assert.equal(value.identityFingerprint,fingerprint);
  assert.equal(fs.readFileSync(path.join(directory,'app-rsa-key.pem'),'utf8'),pair.privateKey.export({type:'pkcs8',format:'pem'}));
 }finally{global.fetch=original;}
});
test('an explicit console target only opens fullscreen on a different computer', async () => {
 const original = global.fetch;
 global.fetch = async (_url, options) => Response.json({
  ticket: 'a'.repeat(43), expiresAt: JSON.parse(options.body).expiresAt,
 });
 try {
  for (const deviceId of ['test-device', 'another-device']) {
   const result = await openComputerUseWeb(deps(), { employeeId: 'employee', deviceId });
   const destination = new URL(result.url);
   assert.equal(destination.pathname, '/chats');
   assert.equal(destination.searchParams.get('employeeId'), 'employee');
   assert.equal(destination.searchParams.has('desktopFullscreen'), deviceId === 'another-device');
  }
 } finally {
  global.fetch = original;
 }
});
test('disabled access, wrong owner and insecure origin cannot issue or open a handoff',async()=>{
 const original=global.fetch;let calls=0;global.fetch=async()=>{calls++;throw Error('must not reach account server')};
 try{
  await assert.rejects(openComputerUseWeb(deps({device:async()=>({deviceId:'test-device',ownerId:'other',enabled:true})})));
  await assert.rejects(openComputerUseWeb(deps({device:async()=>({deviceId:'test-device',ownerId:'owner',enabled:false})})));
  await assert.rejects(openComputerUseWeb(deps({origin:()=> 'http://example.test'})));
  assert.equal(calls,0);
 }finally{global.fetch=original;}
});
test('account switch after ticket issue cancels it and does not open the browser',async()=>{
 const original=global.fetch;let reads=0,opened=false,canceled=false;
 global.fetch=async(url,options)=>{
  if(options.method==='DELETE'){canceled=true;return Response.json({canceled:true})}
  return Response.json({ticket:'b'.repeat(43),expiresAt:JSON.parse(options.body).expiresAt});
 };
 try{
  await assert.rejects(openComputerUseWeb(deps({account:async()=> ++reads===1?account:{...account,userId:'other'},
   open:async()=>{opened=true}})),/changed during/);
  assert.equal(opened,false);assert.equal(canceled,true);
 }finally{global.fetch=original;}
});

test('CLI environment chooses canonical Dev while retaining explicit original Dev aliases',()=>{
 assert.equal(resolveComputerUseWebOrigin('dev','https://dev.aglit.ai','https://console.aglit.app',null,true),'https://dev.aglit.ai');
 assert.equal(resolveComputerUseWebOrigin('dev','https://console.aglit.app','https://console.aglit.app',null,true),'https://dev.aglit.ai');
 assert.throws(()=>resolveComputerUseWebOrigin('dev','https://console.aglit.app','https://console.aglit.app',null,false));
 assert.throws(()=>resolveComputerUseWebOrigin('dev','https://staging.aglit.ai','https://staging.aglit.ai',null,true));
 assert.throws(()=>resolveComputerUseWebOrigin('production','https://dev.aglit.ai','https://dev.aglit.ai',null,false));
 assert.equal(resolveComputerUseWebOrigin('staging','https://staging.aglit.ai','https://staging.aglit.ai',null,false),'https://staging.aglit.ai');
 assert.equal(resolveComputerUseWebOrigin('dev','https://company.example','https://company.example','https://company.example',true),'https://company.example');
 assert.throws(()=>resolveComputerUseWebOrigin('dev','https://dev.aglit.ai','https://dev.aglit.ai','https://company.example',true));
});


test('legacy native Google login obtains a session through the canonical login flow',async()=>{
 const current={user:{id:'owner',email:'Owner@example.test',provider:'google'},tokens:{accessToken:'private-provider-fixture'}};
 const calls=[];
 const result=await transferComputerUseWebSession(current,async(...args)=>{
  calls.push(args);return{user:{id:'owner',email:'owner@example.test'},sessionId:'cookie',csrfToken:'csrf'};
 });
 assert.deepEqual(calls,[['/users/create-with-oauth',{provider:'google',accessToken:'private-provider-fixture'},'POST']]);
 assert.deepEqual(result,{sessionId:'cookie',csrfToken:'csrf'});
 for(const response of [{user:{id:'other',email:'owner@example.test'},sessionId:'cookie',csrfToken:'csrf'},
  {user:{id:'owner',email:'other@example.test'},sessionId:'cookie',csrfToken:'csrf'},
  {requiresPasskey:true}])
  await assert.rejects(transferComputerUseWebSession(current,async()=>response),/verification/);
});
test('existing sessions and other providers retain ordinary transfer and fail closed',async()=>{
 for(const current of [
  {user:{id:'owner',email:'owner@example.test',provider:'google'},tokens:{accessToken:'fixture'},publicApiSession:{sessionId:'existing'}},
  {user:{id:'owner',email:'owner@example.test',provider:'oidc'},tokens:{accessToken:'fixture'}}]){
  await assert.rejects(transferComputerUseWebSession(current,async(route,body,method)=>{
   assert.equal(route,'/users/me/session-transfer');assert.deepEqual(body,{});assert.equal(method,undefined);throw Error('expired');
  }),/expired/);
 }
});
