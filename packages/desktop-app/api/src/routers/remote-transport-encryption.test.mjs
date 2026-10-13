import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';
import { stripTypeScriptTypes } from 'node:module';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// Run the actual production modules with their external service dependencies injected.
// No Electron, userData, network, timers, or package installation is needed.
function loadSource(relativePath, dependencies, exports) {
  const path = fileURLToPath(new URL(relativePath, import.meta.url));
  const source = stripTypeScriptTypes(readFileSync(path, 'utf8'))
    .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];\s*/gm, '')
    .replace(/\bexport\s+(?=(?:const|function|class))/g, '');
  return new Function(...Object.keys(dependencies), `${source}\nreturn {${exports.join(',')}};`)(...Object.values(dependencies));
}
const key = randomBytes(32);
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
    json(body) { this.body = body; return this; },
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
    Buffer, createHash, SystemSettingsService, RemoteSessionService,
    REMOTE_SESSION_COOKIE: 'aglit_remote_session',
    RemoteAccessAssetsServer: {setRemoteSessionCookie() {}},
    container: {resolve: token => token === SystemSettingsService ? {isAnywhereAccessTwoFactorRequired: async () => true} : service},
  }, ['requireTwoFactorSession']);
  const request = (overrides={}) => ({
    remoteUser: {email: session.userEmail}, method:'GET', path:'/chats/private',
    originalUrl:'/remote-access/api/chats/private?deviceId=device', url:'/chats/private',
    query:{}, headers:{'x-aglit-remote-session':'valid-token','x-aglit-worker-identity-signature':'trusted-relay','x-aglit-request-nonce':'read-nonce','x-aglit-request-signature':'valid-proof','x-aglit-request-version':'2','x-aglit-request-timestamp':'123'},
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
  assert.deepEqual(decryptRemoteSessionPayload(key,res.body),{conversation:{messages:['private content']}});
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
  await f.requireTwoFactorSession(f.request({method:'POST',body:{command:'private'},headers:{'x-aglit-remote-session':'valid-token','x-aglit-request-nonce':'n','x-aglit-request-signature':'valid-proof'}}),clear,()=>{next=true;});
  assert.equal(clear.statusCode,400); assert.equal(decryptRemoteSessionPayload(key,clear.body).reason,'encryption_required');
  assert.equal(next,false);
});
test('encrypted mutation verifies device proof with method URL and token before decryption', async () => {
  const f=middlewareFixture(); const res=response(); let next=false;
  const req=f.request({method:'POST',body:encryptRemoteSessionPayload({command:'safe'},key),headers:{'x-aglit-remote-session':'valid-token','x-aglit-request-nonce':'n','x-aglit-request-signature':'valid-proof','x-aglit-request-version':'2','x-aglit-request-timestamp':'123'}});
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
const sse=loadSource('./remote-access-sse.ts',{
  createEncryptedSseEncoder, container:{resolve:()=>cryptoService}, RemoteSessionService:Symbol('sessions'),
},['wrapRemoteSseWrite','writeRemoteSseData']);
test('SSE writer encrypts split UTF8 events and multiple events, including the final end chunk',()=>{
  const res=response(); const req={remoteUser:{email:'test@example.invalid'},encryptionKey:key};
  sse.wrapRemoteSseWrite(req,res);
  const frame=Buffer.from('data: {"text":"private 🌱"}\n\ndata: {"text":"second"}\n\n');
  const split=frame.indexOf(Buffer.from('🌱'))+2;
  res.write(frame.subarray(0,split)); assert.equal(res.bytes.length,0);
  res.write(frame.subarray(split));
  res.end('data: {"text":"tail"}');
  const output=res.bytes.join(''); assert.ok(!output.includes('private')); assert.ok(!output.includes('second'));
  const decoded=output.split('\n\n').filter(Boolean).map(line=>decryptRemoteSessionPayload(key,JSON.parse(line.slice(6))));
  assert.deepEqual(decoded,[{text:'private 🌱'},{text:'second'},{text:'tail'}]);
});
test('SSE encryption failure and missing remote keys never write plaintext',()=>{
  const res=response(); assert.equal(sse.writeRemoteSseData({originalUrl:'/remote-access/api/chats'},res,{private:'message'}),false);
  assert.equal(res.destroyed,true); assert.equal(res.bytes.length,0);
  const encoder=createEncryptedSseEncoder(()=>{throw Error('bad key');});
  assert.throws(()=>encoder.push('data: {"private":"message"}\n\n'),/bad key/);
});
test('SSE write helper and wrapper encrypt once and preserve local SSE',()=>{
  const res=response(); const req={encryptionKey:key}; sse.wrapRemoteSseWrite(req,res);
  sse.writeRemoteSseData(req,res,{text:'once'});
  assert.deepEqual(decryptRemoteSessionPayload(key,JSON.parse(res.bytes[0].slice(6))),{text:'once'});
  const local=response(); sse.writeRemoteSseData({},local,{text:'local'});
  assert.equal(local.bytes[0],'data: {"text":"local"}\n\n');
});
const voice=loadSource('../services/voice/voice-transport-security.ts',{
  randomBytes, encryptRemoteSessionPayload, decryptRemoteSessionPayload,isRemoteSessionEncryptedPayload,
},['requireRemoteVoiceEncryption','encodeVoiceJson','decodeVoiceJson']);
test('all remote voice requires encryption and every JSON control/transcript is authenticated',()=>{
  assert.throws(()=>voice.requireRemoteVoiceEncryption(true,false,key),/required/);
  assert.throws(()=>voice.requireRemoteVoiceEncryption(true,true,null),/required/);
  voice.requireRemoteVoiceEncryption(true,true,key);
  const encoded=voice.encodeVoiceJson({type:'transcription',text:'private words'},true,key);
  assert.ok(!encoded.includes('private words'));
  assert.deepEqual(voice.decodeVoiceJson(encoded,true,key),{type:'transcription',text:'private words'});
  assert.throws(()=>voice.decodeVoiceJson('{"type":"config"}',true,key),/Encrypted/);
  const bad=JSON.parse(encoded); bad.ciphertext=Buffer.alloc(32).toString('base64');
  assert.throws(()=>voice.decodeVoiceJson(JSON.stringify(bad),true,key));
});
const browser=loadSource('../../../src/utils/encrypted-voice-socket.ts',{},['encryptVoiceSocketMessages']);
test('browser voice encrypts controls before sending subsequent binary frames',async()=>{
  const sent=[]; const socket={readyState:1,send:value=>sent.push(value),close(){this.readyState=3;}};
  browser.encryptVoiceSocketMessages(socket,async value=>encryptRemoteSessionPayload(value,key),error=>{throw error;});
  socket.send(JSON.stringify({type:'config',text:'private'})); socket.send(new Uint8Array([1,2]));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sent.length,2); assert.deepEqual(decryptRemoteSessionPayload(key,JSON.parse(sent[0])),{type:'config',text:'private'});
  assert.deepEqual(sent[1],new Uint8Array([1,2]));
});

test('relay-visible bearer token alone cannot authorize a protected read',async()=>{
  const f=middlewareFixture(),res=response();let next=false;
  await f.requireTwoFactorSession(f.request({headers:{'x-aglit-remote-session':'valid-token'}}),res,()=>{next=true;});
  assert.equal(res.statusCode,401);assert.equal(res.body.reason,'signature_required');assert.equal(next,false);
});
