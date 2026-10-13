import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';
import { stripTypeScriptTypes } from 'node:module';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ServerResponse, IncomingMessage } from 'node:http';
import { Duplex } from 'node:stream';

// Run the actual production modules with their external service dependencies injected.
// No Electron, userData, network, timers, or package installation is needed.
function loadSource(relativePath, dependencies, exports) {
  const path = fileURLToPath(new URL(relativePath, import.meta.url));
  const source = stripTypeScriptTypes(readFileSync(path, 'utf8'))
    .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];\s*/gm, '')
    .replace(/\bexport\s+(?=(?:async\s+)?(?:const|function|class))/g, '');
  return new Function(...Object.keys(dependencies), `${source}\nreturn {${exports.join(',')}};`)(...Object.values(dependencies));
}
const binding = loadSource('../../../../crypto/src/remote-channel-binding.ts', {}, ['bindRemoteResponse','unwrapRemoteResponse','createRemoteFrameEncoder','createRemoteFrameDecoder','createAuthenticatedRemoteChannel']);
const key = randomBytes(32);
const nonce = 'request-nonce-0123456789';
const decodeResponse = (res, requestNonce=nonce) => binding.unwrapRemoteResponse(decryptRemoteSessionPayload(key,res.body),requestNonce,res.statusCode);
function encryptRemoteSessionPayload(payload, secret, random = randomBytes) {
  const nonce = Buffer.from(random(12));
  const cipher = createCipheriv('aes-256-gcm', secret, nonce);
  const bytes = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final(), cipher.getAuthTag()]);
  return {_aglitEncrypted: true, algorithm: 'AES-256-GCM', nonce: nonce.toString('base64'), ciphertext: bytes.toString('base64')};
}
function decryptRemoteSessionPayload(secret, envelope) {
  const bytes = Buffer.from(envelope.ciphertext, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', secret, Buffer.from(envelope.nonce, 'base64'));
  decipher.setAuthTag(bytes.subarray(-16));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(0, -16)), decipher.final()]).toString());
}
const isRemoteSessionEncryptedPayload = value => value?._aglitEncrypted === true;
const cryptoService = {
  isEncryptedEnvelope: isRemoteSessionEncryptedPayload,
  encryptPayloadWithKey: (secret, value) => encryptRemoteSessionPayload(value, secret),
  decryptPayloadWithKey: decryptRemoteSessionPayload,
};
function response() {
  return {
    headers: new Map(), body: undefined, statusCode: 200, bytes: [], destroyed: false,
    writableEnded: false, writableLength: 0, headersSent: false,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; this.writableEnded = true; return this; },
    send(body) { this.body = body; this.writableEnded = true; return this; },
    flushHeaders() { this.headersSent = true; },
    writeHead(code) { this.statusCode = code; this.headersSent = true; return this; },
    setHeader(name, value) { this.headers.set(name.toLowerCase(), value); },
    getHeader(name) { return this.headers.get(name.toLowerCase()); },
    removeHeader(name) { this.headers.delete(name.toLowerCase()); },
    write(data) { this.bytes.push(String(data)); return true; },
    end(data) { if (data) this.write(data); this.writableEnded = true; return this; },
    destroy() { this.destroyed = true; },
  };
}
function middlewareFixture() {
  const SystemSettingsService = Symbol('settings');
  const RemoteSessionService = Symbol('sessions');
  const calls = [];
  const session = {sessionId:'test-session', userEmail:'test@example.invalid'};
  const service = {
    ...cryptoService,
    validateSessionToken: async ({sessionToken}) => ({session: sessionToken === 'valid-token' ? session : null}),
    sessionHasSigningKey: async () => true,
    verifyRequestSignature: async (...args) => { calls.push(args); return {valid: args[3] === 'valid-proof'}; },
    verifyUrlSignature: async () => ({valid: false}),
    getEncryptionContext: async () => ({key, algorithm:'ECDH-P256'}),
    getServerEncryptionPublicKey: async () => 'public-key',
    repairEncryptionKeys: async () => ({repaired:false}),
  };
  const {requireTwoFactorSession} = loadSource('./remote-access-two-factor-middleware.ts', {
    Buffer, createHash, SystemSettingsService, RemoteSessionService, ...binding, ...principal,
    REMOTE_SESSION_COOKIE: 'aglit_remote_session',
    RemoteAccessAssetsServer: {setRemoteSessionCookie() {}},
    container: {resolve: token => token === SystemSettingsService ? {isAnywhereAccessTwoFactorRequired: async () => true} : service},
  }, ['requireTwoFactorSession']);
  const request = (overrides={}) => ({
    remoteUser: {email: session.userEmail}, method:'GET', path:'/chats/private',
    originalUrl:'/remote-access/api/chats/private?deviceId=device', url:'/chats/private',
    query:{}, headers:{'x-aglit-remote-session':'valid-token','x-aglit-worker-identity-signature':'trusted-relay','x-aglit-request-nonce':nonce,'x-aglit-request-signature':'valid-proof','x-aglit-request-version':'2','x-aglit-request-timestamp':'123'},
    get(name) { return this.headers[name.toLowerCase()]; }, ...overrides,
  });
  return {requireTwoFactorSession, request, calls};
}

test('ordinary worker-signed chat GET establishes E2EE and returns ciphertext', async () => {
  const f = middlewareFixture(); const req = f.request(); const res = response(); let next = false;
  await f.requireTwoFactorSession(req,res,()=>{next=true;});
  assert.equal(next,true); assert.deepEqual(req.encryptionKey,key);
  res.json({conversation:{messages:['private content']}});
  assert.ok(!JSON.stringify(res.body).includes('private content'));
  assert.deepEqual(decodeResponse(res),{conversation:{messages:['private content']}});
  assert.equal(res.getHeader('x-aglit-encrypted'),'1');
});
test('relay signature alone cannot authorize a viewer GET or plaintext mutation', async () => {
  const f = middlewareFixture(); let next = false;
  const missing = response();
  await f.requireTwoFactorSession(f.request({headers:{'x-aglit-worker-identity-signature':'trusted-relay'}}),missing,()=>{next=true;});
  assert.equal(missing.statusCode,401); assert.equal(next,false);
  const unsigned = response();
  await f.requireTwoFactorSession(f.request({method:'POST',body:{command:'private'},headers:{'x-aglit-remote-session':'valid-token'}}),unsigned,()=>{next=true;});
  assert.equal(unsigned.statusCode,401); assert.equal(unsigned.body.reason,'signature_required');
  const clear = response();
  await f.requireTwoFactorSession(f.request({method:'POST',body:{command:'private'},headers:{'x-aglit-remote-session':'valid-token','x-aglit-request-nonce':nonce,'x-aglit-request-signature':'valid-proof'}}),clear,()=>{next=true;});
  assert.equal(clear.statusCode,400); assert.equal(decodeResponse(clear).reason,'encryption_required');
  assert.equal(next,false);
});
test('encrypted mutation verifies device proof with method URL and token before decryption', async () => {
  const f=middlewareFixture(); const res=response(); let next=false;
  const req=f.request({method:'POST',body:encryptRemoteSessionPayload({command:'safe'},key),headers:{'x-aglit-remote-session':'valid-token','x-aglit-request-nonce':nonce,'x-aglit-request-signature':'valid-proof','x-aglit-request-version':'2','x-aglit-request-timestamp':'123'}});
  await f.requireTwoFactorSession(req,res,()=>{next=true;});
  assert.equal(next,true); assert.deepEqual(req.body,{command:'safe'});
  assert.deepEqual(f.calls[0][4],{version:'2',timestamp:'123',method:'POST',path:req.originalUrl,sessionToken:'valid-token'});
});
test('historical stream GET no longer bypasses key attachment',async()=>{
  const f=middlewareFixture(); const req=f.request({path:'/session-live-streams/private'}); const res=response();
  await f.requireTwoFactorSession(req,res,()=>{});
  assert.deepEqual(req.encryptionKey,key);
});

const {createEncryptedSseEncoder}=loadSource('./remote-sse-encryption.ts',{StringDecoder,Buffer},['createEncryptedSseEncoder']);
const principal=loadSource('../middleware/remote-channel-principal.ts',{createEncryptedSseEncoder},['prepareRemoteChannelResponse','admitPreparedRemoteChannel','getAuthenticatedRemoteChannel']);
const prepare=(req,res)=>{
 principal.prepareRemoteChannelResponse(req,res,{kind:'viewer',requestNonce:nonce,
  sealResponse:(payload,status)=>encryptRemoteSessionPayload(binding.bindRemoteResponse(payload,nonce,status),key),
  stream:status=>{const e=binding.createRemoteFrameEncoder({channel:'http',direction:'response',requestNonce:nonce,httpStatus:status});return {seal:payload=>encryptRemoteSessionPayload(e.encode(payload),key),close:()=>encryptRemoteSessionPayload(e.close(),key)};}
 });principal.admitPreparedRemoteChannel(req);
};
const sse=loadSource('./remote-access-sse.ts',{
  getAuthenticatedRemoteChannel:principal.getAuthenticatedRemoteChannel,
},['wrapRemoteSseWrite','writeRemoteSseData']);
test('SSE writer encrypts split UTF8 events and multiple events, including the final end chunk',()=>{
  const res=response(); const req={remoteUser:{email:'test@example.invalid'},encryptionKey:key};
  prepare(req,res);res.setHeader('Content-Type','text/event-stream');sse.wrapRemoteSseWrite(req,res);
  const frame=Buffer.from('data: {"text":"private 🌱"}\n\ndata: {"text":"second"}\n\n');
  const split=frame.indexOf(Buffer.from('🌱'))+2;
  res.write(frame.subarray(0,split)); assert.equal(res.bytes.length,0);
  res.write(frame.subarray(split));
  res.end('data: {"text":"tail"}');
  const output=res.bytes.join(''); assert.ok(!output.includes('private')); assert.ok(!output.includes('second'));
  const decoder=binding.createRemoteFrameDecoder({channel:'http',direction:'response',requestNonce:nonce,httpStatus:200});
  const decoded=output.split('\n\n').filter(Boolean).map(line=>decoder.accept(decryptRemoteSessionPayload(key,JSON.parse(line.slice(6)))));
  assert.deepEqual(decoded,[{done:false,payload:{_aglitSse:2,data:{text:'private 🌱'}}},{done:false,payload:{_aglitSse:2,data:{text:'second'}}},{done:false,payload:{_aglitSse:2,data:{text:'tail'}}},{done:true}]);decoder.assertComplete();
});
test('SSE encryption failure and missing remote keys never write plaintext',()=>{
  const res=response(); assert.equal(sse.writeRemoteSseData({originalUrl:'/remote-access/api/chats'},res,{private:'message'}),false);
  assert.equal(res.destroyed,true); assert.equal(res.bytes.length,0);
  const encoder=createEncryptedSseEncoder(()=>{throw Error('bad key');});
  assert.throws(()=>encoder.push('data: {"private":"message"}\n\n'),/bad key/);
});
test('SSE write helper and wrapper encrypt once and preserve local SSE',()=>{
  const res=response(); const req={encryptionKey:key};prepare(req,res);res.setHeader('Content-Type','text/event-stream');sse.wrapRemoteSseWrite(req,res);
  sse.writeRemoteSseData(req,res,{text:'once'});
  assert.deepEqual(binding.unwrapRemoteResponse(decryptRemoteSessionPayload(key,JSON.parse(res.bytes[0].slice(6))),nonce,200),{_aglitSse:2,data:{text:'once'}});
  const local=response(); sse.writeRemoteSseData({},local,{text:'local'});
  assert.equal(local.bytes[0],'data: {"text":"local"}\n\n');
});
const voiceCodec=loadSource('../../../../crypto/src/remote-voice-channel.ts',{
 ...binding,remoteSessionBytesToBase64:value=>Buffer.from(value).toString('base64'),remoteSessionBase64ToBytes:value=>new Uint8Array(Buffer.from(value,'base64')),
},['createRemoteVoiceChannel']);
const voice=loadSource('../services/voice/voice-transport-security.ts',{
 randomBytes,encryptRemoteSessionPayload,decryptRemoteSessionPayload,...voiceCodec,
},['requireRemoteVoiceEncryption','createEndpointVoiceChannel']);
const identity='a'.repeat(64);
const clientVoice=(requestNonce=nonce)=>voiceCodec.createRemoteVoiceChannel({verifiedIdentityFingerprint:identity,requestNonce,role:'initiator',crypto:{encrypt:value=>encryptRemoteSessionPayload(value,key),decrypt:value=>decryptRemoteSessionPayload(key,value)}});
test('remote voice audio/control share bound sequence and require both authenticated terminals',async()=>{
 assert.throws(()=>voice.requireRemoteVoiceEncryption(true,false,key),/required/);
 assert.throws(()=>voice.requireRemoteVoiceEncryption(true,true,null),/required/);
 const server=voice.createEndpointVoiceChannel(key,nonce,identity),client=clientVoice();
 const config=await client.sealJson({type:'config',text:'private words'});
 const audio=await client.sealAudio(new Uint8Array([1,2,3]));
 assert.ok(!config.includes('private words'));assert.ok(!Buffer.from(audio).includes(Buffer.from('AQID')));
 assert.deepEqual(await server.open(config),{done:false,payload:{type:'config',text:'private words'}});
 assert.deepEqual(await server.open(audio),{done:false,audio:new Uint8Array([1,2,3])});
 assert.deepEqual(await client.open(await server.sealJson({type:'transcription',text:'private'})),{done:false,payload:{type:'transcription',text:'private'}});
 assert.deepEqual(await client.open(await server.sealAudio(new Uint8Array([4,5]))),{done:false,audio:new Uint8Array([4,5])});
 await server.open(await client.closeSend());server.assertReceiveComplete();
 await client.open(await server.closeSend());client.assertReceiveComplete();
});
test('voice rejects plaintext, reflection, cross-handshake, replay and reordering then fails permanently',async()=>{
 for(const attack of ['plaintext','reflection','nonce','replay','order']){
  const client=clientVoice(),server=voice.createEndpointVoiceChannel(key,nonce,identity);
  const first=await client.sealJson({type:'config'}),second=await client.sealAudio(new Uint8Array([1]));
  let bad=first;
  if(attack==='plaintext')bad='{"type":"config"}';
  if(attack==='reflection')bad=await server.sealAudio(new Uint8Array([1]));
  if(attack==='nonce')bad=await clientVoice('different-nonce-0123456789').sealJson({type:'config'});
  if(attack==='replay')await server.open(first);
  if(attack==='order')bad=second;
  await assert.rejects(server.open(bad));
  await assert.rejects(server.open(first));await assert.rejects(server.sealJson({type:'pong'}));
 }
 const client=clientVoice();assert.throws(()=>client.assertReceiveComplete(),/authentication failed/);
});
test('voice tampering cannot resume, and endpoint key is immutable after connection',async()=>{
 const captured=Buffer.from(key),server=voice.createEndpointVoiceChannel(captured,nonce,identity),client=clientVoice();captured.fill(0);
 assert.equal((await server.open(await client.sealJson({type:'ping'}))).payload.type,'ping');
 const wire=await client.sealAudio(new Uint8Array([9]));wire[wire.length-1]^=1;
 await assert.rejects(server.open(wire));await assert.rejects(server.sealAudio(new Uint8Array([1])));
});
const browser=loadSource('../../../src/utils/encrypted-voice-socket.ts',voiceCodec,['encryptVoiceSocketMessages']);
test('browser socket serializes control/audio/terminal encryption and verifies response channel',async()=>{
 const sent=[];const socket={readyState:1,send:value=>sent.push(value),close(){this.readyState=3;}};
 const adapter=browser.encryptVoiceSocketMessages(socket,{verifiedIdentityFingerprint:identity,requestNonce:nonce,role:'initiator',crypto:{encrypt:async value=>{await new Promise(resolve=>setImmediate(resolve));return encryptRemoteSessionPayload(value,key);},decrypt:value=>decryptRemoteSessionPayload(key,value)}},error=>{throw error;});
 socket.send(JSON.stringify({type:'config',text:'private'}));socket.send(new Uint8Array([1,2]));socket.close(1000);
 for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));
 const server=voice.createEndpointVoiceChannel(key,nonce,identity);
 assert.equal(sent.length,3);assert.equal((await server.open(sent[0])).payload.type,'config');
 assert.deepEqual((await server.open(sent[1])).audio,new Uint8Array([1,2]));assert.deepEqual(await server.open(sent[2]),{done:true});server.assertReceiveComplete();
 assert.equal((await adapter.open(await server.sealJson({type:'transcription'}))).payload.type,'transcription');
 await adapter.open(await server.closeSend());adapter.assertReceiveComplete();
});

test('relay-visible bearer token alone cannot authorize a protected read',async()=>{
  const f=middlewareFixture(),res=response();let next=false;
  await f.requireTwoFactorSession(f.request({headers:{'x-aglit-remote-session':'valid-token'}}),res,()=>{next=true;});
  assert.equal(res.statusCode,401);assert.equal(res.body.reason,'signature_required');assert.equal(next,false);
});

test('one responder encrypts raw send, write/end, status and private headers',()=>{
 for(const kind of ['send','write','end']){
  const req={},res=response();prepare(req,res);res.status(201);res.setHeader('Content-Type','image/png');res.setHeader('Content-Disposition','attachment; filename="private.png"');res.setHeader('ETag','secret-fingerprint');
  res.writeHead(201,{'Content-Length':'999'});res.flushHeaders();assert.equal(res.headersSent,false);
  if(kind==='send')res.send(Buffer.from('private bytes'));
  else if(kind==='write'){res.write(Buffer.from('private '));res.end(Buffer.from('bytes'));}
  else res.end(Buffer.from('private bytes'));
  const payload=decodeResponse(res);assert.equal(Buffer.from(payload.data,'base64').toString(),'private bytes');assert.equal(payload.contentType,'image/png');assert.equal(payload.filename,'private.png');
  assert.equal(res.getHeader('content-disposition'),undefined);assert.equal(res.getHeader('etag'),undefined);assert.equal(res.getHeader('content-length'),undefined);assert.equal(res.getHeader('x-aglit-encrypted'),'1');
  assert.throws(()=>binding.unwrapRemoteResponse(decryptRemoteSessionPayload(key,res.body),nonce,200),/authentication failed/);
 }
});
test('empty success responses and empty SSE contain authenticated records',()=>{
 for(const status of [200,204,205]){const req={},res=response();prepare(req,res);res.status(status);res.end();assert.equal(res.statusCode,200);assert.equal(decodeResponse(res),null);}
 const req={},res=response();prepare(req,res);res.setHeader('Content-Type','text/event-stream');res.end();
 const decoder=binding.createRemoteFrameDecoder({channel:'http',direction:'response',requestNonce:nonce,httpStatus:200});
 assert.deepEqual(decoder.accept(decryptRemoteSessionPayload(key,JSON.parse(res.bytes[0].slice(6)))),{done:true});decoder.assertComplete();
});
test('request AEAD failure closes channel and cannot emit plaintext or repair',async()=>{
 const f=middlewareFixture(),res=response();let next=false;const body=encryptRemoteSessionPayload({private:'payload'},key);body.ciphertext=Buffer.alloc(32).toString('base64');
 await f.requireTwoFactorSession(f.request({method:'POST',body}),res,()=>{next=true;});assert.equal(res.destroyed,true);assert.equal(res.body,undefined);assert.equal(next,false);
});
test('handler binary metadata is sealed exactly once and cannot be replayed across requests',()=>{
 const req={},res=response();prepare(req,res);res.json({_binary:true,encoding:'base64',data:Buffer.from('asset').toString('base64'),filename:'private.txt'});
 const value=decodeResponse(res);assert.equal(value.filename,'private.txt');assert.equal(value._aglitEncrypted,undefined);
 assert.throws(()=>binding.unwrapRemoteResponse(decryptRemoteSessionPayload(key,res.body),'other-request-0123456789',200),/authentication failed/);
});

test('one admission gate denies transport/API-key/email/body credential claims without a verified channel',async()=>{
 const claims=[{'x-aglit-worker-identity-signature':'trusted-relay'},{'x-api-key':'valid-api-key'},{authorization:'Bearer user-token'},{'x-aglit-user-email':'test@example.invalid'},{'x-aglit-remote-session':'valid-token'}];
 for(const headers of claims){
  const f=middlewareFixture(),req=f.request({headers,remoteChannel:{kind:'viewer'},body:{channel:{kind:'viewer'}}}),res=response();let next=false;
  const {requireAuthenticatedRemoteChannel}=loadSource('../middleware/remote-channel-admission.ts',{authenticateEmployeeTaskDelegation:async()=>false,getAuthenticatedRemoteChannel:principal.getAuthenticatedRemoteChannel,requireTwoFactorSession:f.requireTwoFactorSession},['requireAuthenticatedRemoteChannel']);
  await requireAuthenticatedRemoteChannel(req,res,()=>{next=true;});assert.equal(next,false);assert.equal(res.statusCode,401);
 }
 const req={},res=response();let next=false;
 const admission=loadSource('../middleware/remote-channel-admission.ts',{authenticateEmployeeTaskDelegation:async()=>false,getAuthenticatedRemoteChannel:principal.getAuthenticatedRemoteChannel,requireTwoFactorSession:async(_req,_res,next)=>next()},['requireAuthenticatedRemoteChannel']);
 await admission.requireAuthenticatedRemoteChannel(req,res,()=>{next=true;});assert.equal(next,false);assert.equal(res.statusCode,401);
});

test('central responder works through real Node HTTP writeHead and Express-style json/send/end',async()=>{
 const wire=[];const socket=new Duplex({read(){},write(chunk,_encoding,done){wire.push(Buffer.from(chunk));done();}});
 const incoming=new IncomingMessage(socket);incoming.method='GET';incoming.httpVersionMajor=1;incoming.httpVersionMinor=1;
 const res=new ServerResponse(incoming);res.assignSocket(socket);
 res.status=function(code){this.statusCode=code;return this;};
 res.json=function(payload){this.setHeader('Content-Type','application/json');return this.send(JSON.stringify(payload));};
 res.send=function(payload){const bytes=Buffer.from(payload);this.setHeader('Content-Length',bytes.length);this.end(bytes);return this;};
 const req={};prepare(req,res);res.setHeader('Content-Disposition','attachment; filename="private.txt"');res.json({secret:'real HTTP body'});
 await new Promise(resolve=>setImmediate(resolve));
 const output=Buffer.concat(wire).toString();assert.ok(output.startsWith('HTTP/1.1 200'));assert.ok(!output.includes('real HTTP body'));assert.ok(!output.includes('private.txt'));
 const payload=JSON.parse(output.slice(output.indexOf('\r\n\r\n')+4));assert.deepEqual(binding.unwrapRemoteResponse(decryptRemoteSessionPayload(key,payload),nonce,200),{secret:'real HTTP body'});
 socket.destroy();
});

test('SSE event names, ids and retry values are private authenticated fields',()=>{
 const seen=[];const e=createEncryptedSseEncoder(value=>{seen.push(value);return {ciphertext:'opaque'};});
 const output=e.push('event: metric\nid: private-id\nretry: 2500\ndata: {"value":17}\n\nid: cursor-only\n\n').join('');
 assert.deepEqual(seen,[{_aglitSse:2,event:'metric',id:'private-id',retry:2500,data:{value:17}},{_aglitSse:2,id:'cursor-only'}]);
 assert.ok(!output.includes('metric'));assert.ok(!output.includes('private-id'));assert.ok(!output.includes('2500'));
});

function voiceServiceMethods(start,end) {
 const source=readFileSync(new URL('../services/voice/voice-websocket-service.ts',import.meta.url),'utf8');
 const methods=source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
 return new Function('WebSocket',`${stripTypeScriptTypes(`class Service {${methods}}`)};return Service;`)({OPEN:1});
}
test('actual voice dispatch consumes muted/unconfigured audio and closes on subsequent replay',async()=>{
 const Dispatch=voiceServiceMethods('  private async handleMessage(', '  private tryParseBinaryJsonMessage(');
 const dispatch=new Dispatch();const server=voice.createEndpointVoiceChannel(key,nonce,identity),client=clientVoice();
 const closes=[],events=[],audio=[];const ws={close:(...args)=>closes.push(args)};
 dispatch.voiceChannels=new WeakMap([[ws,server]]);dispatch.handleJsonMessage=async(_,value)=>events.push(value);dispatch.handleAudioData=(_,value)=>audio.push(value);dispatch.closeVoiceSocket=()=>{};
 const session={ws,e2eEnabled:true,isConfigured:false,micMuted:true};
 await dispatch.handleMessage(session,Buffer.from(await client.sealAudio(new Uint8Array([1]))));
 const control=await client.sealJson({type:'config'});await dispatch.handleMessage(session,control);
 assert.equal(events.length,1);assert.equal(audio.length,0);assert.equal(closes.length,0);
 await dispatch.handleMessage(session,control);assert.equal(closes[0][0],4402);assert.equal(events.length,1);
 const unverified={ws:{close:(...args)=>closes.push(args)},e2eEnabled:true,isConfigured:true};
 await dispatch.handleMessage(unverified,'{"type":"config"}');assert.equal(closes.length,2);
});
test('actual voice sender retains channel after session teardown and orders audio with control',async()=>{
 const Sender=voiceServiceMethods('  private sendJson(', '  private clearProviderSubscription(');
 const sender=new Sender(),sent=[],ws={readyState:1,send:value=>sent.push(value),close(){this.readyState=3;}};
 sender.sessions=new Map();sender.voiceChannels=new WeakMap([[ws,voice.createEndpointVoiceChannel(key,nonce,identity)]]);
 sender.sendJson(ws,{type:'transcription',text:'private'});sender.sendAudio({ws,e2eEnabled:true},Buffer.from([2]));sender.closeVoiceSocket(ws,1000,'Done');
 for(let i=0;i<6;i++)await new Promise(resolve=>setImmediate(resolve));
 const client=clientVoice();assert.equal(sent.length,3);assert.equal((await client.open(sent[0])).payload.text,'private');assert.equal((await client.open(sent[1])).audio[0],2);assert.deepEqual(await client.open(sent[2]),{done:true});client.assertReceiveComplete();
});
