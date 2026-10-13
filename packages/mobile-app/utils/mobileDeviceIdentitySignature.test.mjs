import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { constants, createHash, generateKeyPairSync, privateEncrypt, sign, verify } from 'node:crypto';

const require = createRequire(import.meta.url);
const forge = require('node-forge');
const source = fs.readFileSync(new URL('./mobileDeviceIdentity.ts', import.meta.url), 'utf8')
  .replace(/^import[\s\S]*?;\s*$/gm, '');
const context = vm.createContext({ forge, Uint8Array, SecureStore: {},
  verifyDeviceIdentityProof() {},
  sha256: data => new Uint8Array(createHash('sha256').update(data).digest()),
});
vm.runInContext(stripTypeScriptTypes(source).replace(/\bexport\s+/g, '') +
  '\nglobalThis.verifySignature = verifyMobileDeviceIdentitySignature;', context);

const message = 'synthetic native bootstrap signature regression';
const digest = createHash('sha256').update(message).digest();
const digestInfo = Buffer.concat([Buffer.from('3031300d060960864801650304020105000420', 'hex'), digest]);
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048, publicExponent: 3 });
const spki = rsa.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const forgeKey = forge.pki.publicKeyFromAsn1(forge.asn1.fromDer(forge.util.decode64(spki)));
const encoded = (info, paddingLength = 256 - info.length - 3) => Buffer.concat([
  Buffer.from([0, 1]), Buffer.alloc(paddingLength, 0xff), Buffer.from([0]), info,
]);
// Use our synthetic private key only to exercise acceptance of a malformed
// encoded signature. The regression tests the parser flaw, not a forgery tool.
const rawSign = block => privateEncrypt({ key: rsa.privateKey, padding: constants.RSA_NO_PADDING }, block);
const accepts = signature => context.verifySignature(spki, message, signature.toString('base64'));

test('native verifier accepts canonical OpenSSL RSA-SHA256 including e=3 and rejects mutation/weak keys', () => {
  const signature = sign('sha256', message, rsa.privateKey);
  assert.equal(accepts(signature), true);
  assert.equal(context.verifySignature(spki, message + ' changed', signature.toString('base64')), false);
  assert.equal(accepts(signature.subarray(1)), false);
  assert.equal(accepts(Buffer.alloc(256, 0xff)), false);
  const weak = generateKeyPairSync('rsa', { modulusLength: 1024 });
  assert.equal(context.verifySignature(weak.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), message,
    sign('sha256', message, weak.privateKey).toString('base64')), false);
});

test('native verifier rejects nested DigestAlgorithm garbage that vulnerable Forge accepts', () => {
  // SEQUENCE { SEQUENCE { SHA256-OID, NULL, extra OCTET STRING }, OCTET STRING digest }
  const nested = Buffer.concat([Buffer.from('30363012060960864801650304020105000403aabbcc0420', 'hex'), digest]);
  const signature = rawSign(encoded(nested));
  assert.equal(forgeKey.verify(digest.toString('binary'), signature.toString('binary')), true,
    'fixture must exercise the vulnerable default node-forge verifier');
  assert.equal(verify('sha256', message, rsa.publicKey, signature), false);
  assert.equal(accepts(signature), false);
});

test('native verifier requires exact SHA256 DER, all padding, and complete signature block', () => {
  const cases = [
    Buffer.concat([digestInfo, Buffer.from([0])]),
    Buffer.concat([Buffer.from('302f300b06096086480165030402010420', 'hex'), digest]), // absent NULL
    Buffer.concat([Buffer.from('3031300d060960864801650304020205000420', 'hex'), digest]), // other OID
  ];
  for (const malformed of cases) assert.equal(accepts(rawSign(encoded(malformed))), false);
  const badPadding = encoded(digestInfo); badPadding[10] = 0xfe;
  assert.equal(accepts(rawSign(badPadding)), false);
  const shortPadding = Buffer.concat([encoded(digestInfo, 7), Buffer.alloc(256 - digestInfo.length - 10)]);
  assert.equal(accepts(rawSign(shortPadding)), false);
});
