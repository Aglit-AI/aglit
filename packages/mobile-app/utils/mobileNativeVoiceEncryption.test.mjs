import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createCipheriv, createDecipheriv } from 'node:crypto';

const source = fs.readFileSync(new URL('../ios/AglitAI/MobileVoiceSessionModule.swift', import.meta.url), 'utf8');
const key = Buffer.alloc(32, 7);
const nonce = Buffer.alloc(12, 2);
const plaintext = '{"type":"config","language":"synthetic"}';
const cipher = createCipheriv('aes-256-gcm', key, nonce);
const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
const envelope = { _aglitEncrypted: true, algorithm: 'AES-256-GCM', nonce: nonce.toString('base64'), ciphertext: encrypted.toString('base64') };

test('actual Swift voice helpers interoperate with AES-GCM JSON/binary and reject plaintext, tampering and missing keys', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-native-voice-test-'));
  try {
    const start = source.indexOf('    private func encryptJson(');
    const end = source.indexOf('    private func emitJson(', start);
    assert.ok(start > 0 && end > start);
    const helpers = source.slice(start, end).replaceAll('private func ', 'func ');
    const incoming = Buffer.from(JSON.stringify(envelope)).toString('base64');
    const program = `import Foundation\nimport CryptoKit\nclass VoiceCrypto {\nvar aesKey: SymmetricKey?\nfunc emitError(_ message: String) {}\n${helpers}\n}\n` + `
let crypto = VoiceCrypto()
let incoming = String(data: Data(base64Encoded: "${incoming}")!, encoding: .utf8)!
assert(crypto.decryptJson(incoming) == nil)
assert((try? crypto.encryptJson("{}")) == nil)
crypto.aesKey = SymmetricKey(data: Data(repeating: 7, count: 32))
let expected = String(data: Data(base64Encoded: "${Buffer.from(plaintext).toString('base64')}")!, encoding: .utf8)!
assert(crypto.decryptJson(incoming) == expected)
assert(crypto.decryptJson(expected) == nil)
assert(crypto.decryptJson(incoming.replacingOccurrences(of: "AES-256-GCM", with: "AES-128-GCM")) == nil)
assert(crypto.decryptIfNeeded(Data(repeating: 0, count: 27)) == nil)
let sealed = crypto.encryptIfNeeded(Data(expected.utf8))!
assert(crypto.decryptIfNeeded(sealed) == Data(expected.utf8))
var tampered = sealed
tampered[15] ^= 1
assert(crypto.decryptIfNeeded(tampered) == nil)
crypto.aesKey = SymmetricKey(data: Data(repeating: 9, count: 32))
assert(crypto.decryptJson(incoming) == nil)
crypto.aesKey = SymmetricKey(data: Data(repeating: 7, count: 32))
print(try crypto.encryptJson(expected))
`;
    const script = path.join(temp, 'VoiceCrypto.swift');
    fs.writeFileSync(script, program);
    const result = spawnSync('/usr/bin/swift', ['-module-cache-path', path.join(temp, 'cache'), script], { encoding: 'utf8', timeout: 60_000 });
    assert.equal(result.status, 0, result.stderr || String(result.error));
    const outgoing = JSON.parse(result.stdout.trim());
    assert.equal(outgoing._aglitEncrypted, true);
    const ciphertext = Buffer.from(outgoing.ciphertext, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(outgoing.nonce, 'base64'));
    decipher.setAuthTag(ciphertext.subarray(-16));
    assert.equal(Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()]).toString(), plaintext);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});
