import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { spawnSync } from 'node:child_process';
import { createCipheriv, createDecipheriv } from 'node:crypto';

const source = fs.readFileSync(new URL('../ios/AglitAI/MobileVoiceSessionModule.swift', import.meta.url), 'utf8');
const key = Buffer.alloc(32, 7);
const nonce = Buffer.alloc(12, 2);
const channel = 'synthetic_voice_nonce_123456';
const payload = { type: 'config', language: 'synthetic' };
const frame = (sequence, value, extra = {}) => ({ _aglitFrame: 2, channel: 'voice', direction: 'response', requestNonce: channel, sequence, done: false, payload: value, ...extra });
const seal = value => {
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  return Buffer.concat([nonce, cipher.update(JSON.stringify(value)), cipher.final(), cipher.getAuthTag()]);
};
const envelope = value => {
  const encrypted = seal(value);
  return { _aglitEncrypted: true, algorithm: 'AES-256-GCM', nonce: encrypted.subarray(0, 12).toString('base64'), ciphertext: encrypted.subarray(12).toString('base64') };
};
const literal = value => Buffer.from(JSON.stringify(value)).toString('base64');
function loadShared(relative, bindings = {}) {
  const source = fs.readFileSync(new URL(relative, import.meta.url), 'utf8').replace(/^import[\s\S]*?;\s*$/gm, '');
  const names = [...source.matchAll(/export\s+(?:async\s+)?(?:const|function)\s+(\w+)/g)].map(match => match[1]);
  const context = vm.createContext({ Uint8Array, ...bindings });
  vm.runInContext(stripTypeScriptTypes(source).replace(/\bexport\s+/g, '') + '\nObject.assign(globalThis, {' + names.join(',') + '});', context);
  return context;
}
const binding = loadShared('../../crypto/src/remote-channel-binding.ts');
const voice = loadShared('../../crypto/src/remote-voice-channel.ts', {
  createAuthenticatedRemoteChannel: binding.createAuthenticatedRemoteChannel,
  remoteSessionBytesToBase64: bytes => Buffer.from(bytes).toString('base64'),
  remoteSessionBase64ToBytes: text => new Uint8Array(Buffer.from(text, 'base64')),
});
const makeServerChannel = () => voice.createRemoteVoiceChannel({ verifiedIdentityFingerprint: 'a'.repeat(64), requestNonce: channel, role: 'responder', crypto: {
  encrypt: envelope,
  decrypt: encoded => {
    const ciphertext = Buffer.from(encoded.ciphertext, 'base64');
    const decryptor = createDecipheriv('aes-256-gcm', key, Buffer.from(encoded.nonce, 'base64'));
    decryptor.setAuthTag(ciphertext.subarray(-16));
    return JSON.parse(Buffer.concat([decryptor.update(ciphertext.subarray(0, -16)), decryptor.final()]).toString());
  },
} });

test('actual Swift voice adapter rejects reflection/replay/reordering and interoperates with shared JSON/audio/terminal codec', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-native-voice-test-'));
  try {
    const start = source.indexOf('    private func encodeVoiceFrame(');
    const end = source.indexOf('    private func emitJson(', start);
    assert.ok(start > 0 && end > start);
    const helpers = source.slice(start, end).replaceAll('private func ', 'func ');
    const sender = makeServerChannel();
    const incoming = Buffer.from(await sender.sealJson(payload)).toString('base64');
    const binary = Buffer.from(await sender.sealAudio(new Uint8Array(Buffer.from('audio')))).toString('base64');
    const terminal = Buffer.from(await sender.closeSend()).toString('base64');
    const badChannel = literal(envelope(frame(0, payload, { requestNonce: 'different_nonce_1234567890' })));
    const reordered = literal(envelope(frame(1, payload)));
    const audioInText = literal(envelope(frame(0, { _binary: true, encoding: 'base64', data: 'YQ==' })));
    const malformedAudio = seal(frame(0, { _binary: true, encoding: 'base64', data: 'YQ' })).toString('base64');
    const program = `import Foundation\nimport CoreFoundation\nimport CryptoKit\nclass VoiceCrypto {\nvar aesKey: SymmetricKey?\nvar voiceChannelNonce: String? = "${channel}"\nvar voiceSendSequence = 0\nvar voiceSendClosed = false\nvar voiceReceiveSequence = 0\nvar voiceReceiveClosed = false\nvar voiceChannelFailed = false\n${helpers}\n}\n` + `
func session() -> VoiceCrypto { let c = VoiceCrypto(); c.aesKey = SymmetricKey(data: Data(repeating: 7, count: 32)); return c }
func text(_ b: String) -> String { return String(data: Data(base64Encoded: b)!, encoding: .utf8)! }
let incoming = text("${incoming}")
let missing = VoiceCrypto(); missing.aesKey = nil
assert(missing.decryptJson(incoming) == nil)
assert((try? missing.encryptJson("{}")) == nil)
let crypto = session()
let decoded = crypto.decryptJson(incoming)!
let decodedObject = try JSONSerialization.jsonObject(with: Data(decoded.utf8)) as! [String: String]
assert(decodedObject["language"] == "synthetic")
assert(crypto.decryptIfNeeded(Data(base64Encoded: "${binary}")!) == Data("audio".utf8))
assert(crypto.decryptJson(text("${terminal}")) == "null")
assert(crypto.voiceReceiveClosed)
assert(crypto.decryptJson(incoming) == nil)
let replay = session(); assert(replay.decryptJson(incoming) != nil); assert(replay.decryptJson(incoming) == nil)
let other = session(); assert(other.decryptJson(text("${badChannel}")) == nil); assert(other.decryptJson(incoming) == nil)
let order = session(); assert(order.decryptJson(text("${reordered}")) == nil); assert(order.decryptJson(incoming) == nil)
let wrongType = session(); assert(wrongType.decryptJson(text("${audioInText}")) == nil); assert(wrongType.voiceChannelFailed)
let malformedAudio = session(); assert(malformedAudio.decryptIfNeeded(Data(base64Encoded: "${malformedAudio}")!) == nil); assert(malformedAudio.voiceChannelFailed)
let reflection = session(); let reflected = try reflection.encryptJson("{}")
assert(reflection.decryptJson(reflected) == nil)
let binaryReflection = session(); let reflectedAudio = binaryReflection.encryptIfNeeded(Data("audio".utf8))!
assert(binaryReflection.decryptIfNeeded(reflectedAudio) == nil)
assert(session().decryptJson(text("eyJ0eXBlIjoiY29uZmlnIn0=")) == nil)
assert(session().decryptIfNeeded(Data(repeating: 0, count: 27)) == nil)
var tampered = Data(base64Encoded: "${binary}")!; tampered[15] ^= 1
assert(session().decryptIfNeeded(tampered) == nil)
let outgoing = session()
print(try outgoing.encryptJson(text("eyJ0eXBlIjoiY29uZmlnIn0=")))
print(outgoing.encryptIfNeeded(Data("audio".utf8))!.base64EncodedString())
print(try outgoing.closeVoiceJson())
assert((try? outgoing.encryptJson("{}")) == nil)
assert((try? outgoing.closeVoiceJson()) == nil)
`;
    const script = path.join(temp, 'VoiceCrypto.swift');
    fs.writeFileSync(script, program);
    const result = spawnSync('/usr/bin/swift', ['-module-cache-path', path.join(temp, 'cache'), script], { encoding: 'utf8', timeout: 120_000 });
    assert.equal(result.status, 0, result.stderr || String(result.error));
    const lines = result.stdout.trim().split('\n');
    const receiver = makeServerChannel();
    assert.equal((await receiver.open(lines[0])).payload.type, 'config');
    assert.equal(Buffer.from((await receiver.open(new Uint8Array(Buffer.from(lines[1], 'base64')))).audio).toString(), 'audio');
    assert.equal((await receiver.open(lines[2])).done, true);
    receiver.assertReceiveComplete();
    const outgoing = JSON.parse(lines[0]);
    const open = bytes => {
      const c = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12)); c.setAuthTag(bytes.subarray(-16));
      return JSON.parse(Buffer.concat([c.update(bytes.subarray(12, -16)), c.final()]).toString());
    };
    const record = open(Buffer.concat([Buffer.from(outgoing.nonce, 'base64'), Buffer.from(outgoing.ciphertext, 'base64')]));
    assert.equal(record._aglitFrame, 2); assert.equal(record.direction, 'request'); assert.equal(record.requestNonce, channel);
    assert.equal(record.sequence, 0); assert.equal(record.payload.type, 'config');
    const audio = open(Buffer.from(lines[1], 'base64'));
    assert.equal(audio.sequence, 1); assert.equal(audio.direction, 'request');
    assert.equal(Buffer.from(audio.payload.data, 'base64').toString(), 'audio');
    const closeEnvelope = JSON.parse(lines[2]);
    const closeRecord = open(Buffer.concat([Buffer.from(closeEnvelope.nonce, 'base64'), Buffer.from(closeEnvelope.ciphertext, 'base64')]));
    assert.equal(closeRecord.sequence, 2); assert.equal(closeRecord.done, true); assert.equal(closeRecord.payload, undefined);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});
