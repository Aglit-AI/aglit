const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }, fileName: filename,
}).outputText, filename);
const browser = require('../src/browser-remote-session-encryption.ts');
const wire = require('../src/remote-session-crypto.ts');
global.window = { addEventListener() {}, dispatchEvent() {} };

test('browser key restoration requires verified identity and rejects key changes without re-pairing', async () => {
  const client = await browser.generateEncryptionKeyPair();
  const server = await browser.generateEncryptionKeyPair();
  const replacement = await browser.generateEncryptionKeyPair();
  await browser.storeEncryptionKeyPair('synthetic@example.test', client.privateKey, client.publicKeyBase64, {serverPublicKeyBase64:server.publicKeyBase64});
  assert.equal(await browser.isE2EEncryptionReady(), false);
  await assert.rejects(()=>browser.setServerEncryptionPublicKey(server.publicKeyBase64), /Verified device identity/);
  await browser.setServerEncryptionPublicKey(server.publicKeyBase64, {verifiedIdentity:true});
  assert.equal(await browser.isE2EEncryptionReady(), true);
  await assert.rejects(()=>browser.setServerEncryptionPublicKey(replacement.publicKeyBase64), /Verified device identity/);
  const clientPublic = await crypto.subtle.importKey('spki',Buffer.from(client.publicKeyBase64,'base64'),{name:'ECDH',namedCurve:'P-256'},false,[]);
  const bits = await crypto.subtle.deriveBits({name:'ECDH',public:clientPublic},server.privateKey,256);
  const key = new Uint8Array(await crypto.subtle.digest('SHA-256',bits));
  const encrypted = await browser.encryptPayload({secret:'synthetic-only'});
  assert.deepEqual(wire.decryptRemoteSessionPayload(key,encrypted),{secret:'synthetic-only'});
});

test('browser Web Crypto decodes large device payloads and rejects an altered tag', async () => {
  const rawKey = crypto.getRandomValues(new Uint8Array(32));
  const base64Key = wire.remoteSessionBytesToBase64(rawKey);
  const payload = { transcript: 'Encrypted conversation 🪐\n'.repeat(22000) };
  const envelope = wire.encryptRemoteSessionPayload(payload, rawKey, size =>
    crypto.getRandomValues(new Uint8Array(size))
  );
  assert.deepEqual(await browser.decryptPayloadWithAesKeyBase64(envelope, base64Key), payload);
  const ciphertext = wire.remoteSessionBase64ToBytes(envelope.ciphertext);
  ciphertext[ciphertext.length - 1] ^= 1;
  await assert.rejects(() => browser.decryptPayloadWithAesKeyBase64({
    ...envelope, ciphertext: wire.remoteSessionBytesToBase64(ciphertext),
  }, base64Key));
});

test('native browser adapter retains opaque handles and refuses legacy injected private keys', async () => {
  const calls=[];
  window.__AGLIT_MOBILE_CRYPTO_REQUEST__=async request=> {
    calls.push(request);
    if(request.operation==='getKeyInfo') return {publicKeyBase64:'native-public'};
    if(request.operation==='getKeyHandle') return 'native:synthetic-handle';
    if(request.operation==='getServerPublicKey') return 'verified-native-server';
    if(request.operation==='isReady') return true;
    if(request.operation==='decrypt') return {synthetic:'decrypted'};
    if(request.operation==='encrypt') return {_aglitEncrypted:true,algorithm:'AES-256-GCM',nonce:'nonce',ciphertext:'ciphertext'};
  };
  assert.deepEqual(await browser.getStoredEncryptionKeyPair(),{privateKey:null,publicKeyBase64:'native-public'});
  assert.equal(await browser.getDerivedAesKeyBase64(),'native:synthetic-handle');
  assert.deepEqual(await browser.decryptPayloadWithAesKeyBase64({},'native:synthetic-handle'),{synthetic:'decrypted'});
  assert.equal(calls.at(-1).keyHandle,'native:synthetic-handle');
  await assert.rejects(()=>browser.setServerEncryptionPublicKey('relay-replacement',{verifiedIdentity:true}));
  delete window.__AGLIT_MOBILE_CRYPTO_REQUEST__;
  window.__AGLIT_RESTORED_ENCRYPTION_KEYS__={privateKeyBase64:'legacy-private',aesKeyBase64:'legacy-aes'};
  await assert.rejects(()=>browser.getStoredEncryptionKeyPair(),/Native encryption bridge/);
  assert.equal(await browser.isE2EEncryptionReady(),false);
});

test('storage scopes are collision-free and channel key snapshots remain immutable across rotation', async () => {
  delete window.__AGLIT_RESTORED_ENCRYPTION_KEYS__;
  let scope='account+a@example.test:'+ 'x'.repeat(200) + ':device-one';
  browser.configureRemoteSessionEncryptionRuntimeContext({getStorageKey:()=>scope});
  const client=await browser.generateEncryptionKeyPair(), server=await browser.generateEncryptionKeyPair(), replacement=await browser.generateEncryptionKeyPair();
  await browser.storeEncryptionKeyPair('synthetic@example.test',client.privateKey,client.publicKeyBase64,{serverPublicKeyBase64:server.publicKeyBase64,verifiedIdentity:true});
  const snapshot=await browser.captureRemoteSessionCrypto();
  const oldEnvelope=await snapshot.encrypt({synthetic:'old-key'});
  const originalScope=scope;
  for(const different of [originalScope.replace('account+a','account_a'),originalScope.replace('device-one','device-two')]) {
    scope=different; assert.equal(await browser.isE2EEncryptionReady(),false,'punctuation and >160-character suffixes must not alias');
  }
  scope=originalScope;
  assert.equal(await browser.isE2EEncryptionReady(),true);
  await browser.setServerEncryptionPublicKey(replacement.publicKeyBase64,{verifiedIdentity:true});
  assert.deepEqual(await snapshot.decrypt(oldEnvelope),{synthetic:'old-key'});
  await assert.rejects(()=>browser.decryptPayload(oldEnvelope));
  const calls=[];
  window.__AGLIT_MOBILE_CRYPTO_REQUEST__=async req=>{calls.push(req);if(req.operation==='getKeyHandle')return 'native:captured';return req.operation==='encrypt'?oldEnvelope:{native:true};};
  const nativeSnapshot=await browser.captureRemoteSessionCrypto();
  await nativeSnapshot.encrypt({synthetic:true}); await nativeSnapshot.decrypt(oldEnvelope);
  assert.ok(calls.slice(1).every(req=>req.keyHandle==='native:captured'));
  delete window.__AGLIT_MOBILE_CRYPTO_REQUEST__;
});


test('an initializing native WebView cannot fall back to browser private key generation', async () => {
  window.ReactNativeWebView={postMessage(){}};
  const signing=require('../src/request-signing.ts');
  try {
    await assert.rejects(()=>browser.getStoredEncryptionKeyPair(),error=>error.code==='no_encryption_key');
    await assert.rejects(()=>browser.generateEncryptionKeyPair(),/native vault/);
    await assert.rejects(()=>signing.getSigningKeyInfo(),error=>error.code==='no_encryption_key');
    await assert.rejects(()=>signing.generateKeyPair(),/native vault/);
  } finally {delete window.ReactNativeWebView;}
});
