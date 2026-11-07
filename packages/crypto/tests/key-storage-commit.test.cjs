const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }, fileName: filename,
}).outputText, filename);
global.window = { setTimeout, clearTimeout, addEventListener() {} };

let pending;
const rows = new Map();
global.indexedDB = {
  open() {
    const request = {};
    queueMicrotask(() => {
      request.result = {
        transaction(_stores, mode) {
          const tx = {
            objectStore() {
              return {
                put(value) {
                  const result = {};
                  queueMicrotask(() => {
                    pending = {
                      commit() { rows.set(value.key ?? value.id, value); tx.oncomplete?.(); },
                      abort() { tx.error = new Error('synthetic transaction abort'); tx.onabort?.(); },
                    };
                    result.onsuccess?.();
                  });
                  return result;
                },
                get(key) {
                  const result = {};
                  queueMicrotask(() => { result.result = rows.get(key); result.onsuccess?.(); });
                  return result;
                },
              };
            },
          };
          return tx;
        },
      };
      request.onsuccess();
    });
    return request;
  },
};
const encryption = require('../src/browser-remote-session-encryption.ts');
const signing = require('../src/request-signing.ts');
const tick = () => new Promise(resolve => setImmediate(resolve));

test('key storage acknowledges the transaction commit, never request success', async () => {
  const pair = await encryption.generateEncryptionKeyPair();
  const sign = await signing.generateKeyPair();
  for (const [label, save] of [
    ['encryption', () => encryption.storeEncryptionKeyPair('synthetic@example.test', pair.privateKey, pair.publicKeyBase64)],
    ['signing', () => signing.storeKeyPair('synthetic@example.test', sign.privateKey, sign.publicKeyBase64, sign.algorithm)],
    ['server binding', () => encryption.setServerEncryptionPublicKey(pair.publicKeyBase64, { verifiedIdentity: true })],
  ]) {
    pending = null;
    let finished = false;
    const operation = save().then(() => { finished = true; });
    await tick();
    assert.ok(pending, label);
    assert.equal(finished, false, label + ' returned before commit');
    pending.commit();
    await operation;
    assert.equal(finished, true);
  }
});

test('a transaction abort after request success is reported instead of publishing unsaved keys', async () => {
  const pair = await encryption.generateEncryptionKeyPair();
  const sign = await signing.generateKeyPair();
  for (const save of [
    () => encryption.storeEncryptionKeyPair('synthetic@example.test', pair.privateKey, pair.publicKeyBase64),
    () => signing.storeKeyPair('synthetic@example.test', sign.privateKey, sign.publicKeyBase64, sign.algorithm),
    () => encryption.setServerEncryptionPublicKey(pair.publicKeyBase64, { verifiedIdentity: true }),
  ]) {
    pending = null;
    const operation = save();
    const rejection = assert.rejects(operation, /synthetic transaction abort/);
    await tick();
    assert.ok(pending);
    pending.abort();
    await rejection;
  }
});

test('committed signing and verified encryption keys restore after module reload', async () => {
  delete require.cache[require.resolve('../src/browser-remote-session-encryption.ts')];
  delete require.cache[require.resolve('../src/request-signing.ts')];
  const restoredEncryption = require('../src/browser-remote-session-encryption.ts');
  const restoredSigning = require('../src/request-signing.ts');
  assert.equal(await restoredEncryption.hasEncryptionKey(), true);
  assert.equal(await restoredEncryption.isE2EEncryptionReady(), true);
  assert.equal(await restoredSigning.hasSigningKey(), true);
  assert.deepEqual(await restoredSigning.getSigningKeyInfo(), await signing.getSigningKeyInfo());
  const payload = { message: 'synthetic reload round trip' };
  const envelope = await restoredEncryption.encryptPayload(payload);
  assert.deepEqual(await encryption.decryptPayload(envelope), payload);
});
