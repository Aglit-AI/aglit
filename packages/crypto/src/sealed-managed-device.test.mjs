import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
const channelSource = await readFile(
  new URL('./remote-channel-binding.ts', import.meta.url),
  'utf8'
);
const channelUrl =
  'data:text/javascript;base64,' +
  Buffer.from(stripTypeScriptTypes(channelSource)).toString('base64');
const source = (
  await readFile(new URL('./sealed-managed-device.ts', import.meta.url), 'utf8')
).replace("'./remote-channel-binding'", JSON.stringify(channelUrl));
const {
  sealManagedDeviceEnvelope: seal,
  openManagedDeviceEnvelope: open,
  managedDeviceEncryptedByteCount: wireLength,
  parseManagedDeviceEnvelope: parse,
} = await import(
  'data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source)).toString('base64')
);
const pair = () =>
  generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { format: 'pem', type: 'spki' },
    privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
  });
const keys = pair(),
  wrong = pair();
const route = {
  sourceDeviceId: 'manager',
  targetDeviceId: 'employee',
  employeeId: 'agent',
  method: 'POST',
  path: '/remote-access/api/agents/agent/tools/execute',
};
const collect = async (source) => {
  const chunks = [];
  for await (const chunk of source) chunks.push(chunk);
  return Buffer.concat(chunks);
};
async function* chunks(bytes, size = 17) {
  for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
}

test('task bodies and responses remain opaque to relay and authenticate enrolled destination', () => {
  const body = {
    method: 'tools/call',
    params: { arguments: { title: 'secret-task', apiKey: 'secret-key' } },
  };
  const sender = seal(body, keys.publicKey, route);
  assert.equal(JSON.stringify(sender.envelope).includes('secret'), false);
  const receiver = open(sender.envelope, keys.privateKey, route);
  assert.deepEqual(receiver.payload, body);
  const response = receiver.response({ output: 'secret-result' }, 200);
  assert.equal(JSON.stringify(response).includes('secret'), false);
  assert.deepEqual(sender.openResponse(response, 200), { output: 'secret-result' });
  assert.throws(() => sender.openResponse(response, 200), /channel authentication/);
  assert.throws(() => open(sender.envelope, wrong.privateKey, route));
  assert.throws(() => seal(body, keys.publicKey, route).openResponse({ output: 'plaintext' }, 200), /Encrypted/);
  assert.throws(() => sender.openResponse(response, 201));
});
test('cross-request response replay, ciphertext and routing tampering fail closed', () => {
  const a = seal({ secret: 1 }, keys.publicKey, route),
    b = seal({ secret: 1 }, keys.publicKey, route);
  const result = open(a.envelope, keys.privateKey, route).response({ ok: true }, 200);
  assert.throws(() => b.openResponse(result, 200));
  for (const field of [
    'sourceDeviceId',
    'targetDeviceId',
    'employeeId',
    'requestId',
    'path',
    'wrappedKey',
    'iv',
    'tag',
    'ciphertext',
  ]) {
    const changed = {
      ...a.envelope,
      [field]:
        field === 'path'
          ? route.path + '/other'
          : a.envelope[field].slice(0, -1) + (a.envelope[field].endsWith('A') ? 'B' : 'A'),
    };
    assert.throws(
      () => open(changed, keys.privateKey, { method: changed.method, path: changed.path }),
      field
    );
  }
  assert.throws(() => open(a.envelope, keys.privateKey, { ...route, method: 'PUT' }));
  assert.throws(() => parse({ ...a.envelope, plaintext: 'leak' }));
});
test('file frames authenticate before release and roundtrip with fragmented transport', async () => {
  const plain = randomBytes(2 * 65536 + 123),
    sender = seal({ filename: 'private.txt' }, keys.publicKey, { ...route, method: 'PUT' });
  const receiver = open(sender.envelope, keys.privateKey, { ...route, method: 'PUT' });
  const encrypted = await collect(sender.encryptStream(chunks(plain, 7777), plain.length));
  assert.equal(encrypted.length, wireLength(plain.length));
  assert.deepEqual(await collect(receiver.decryptStream(chunks(encrypted), plain.length)), plain);
  assert.throws(() => sender.encryptStream(chunks(plain), plain.length), /already used/);
  const damaged = Buffer.from(encrypted);
  damaged[10] ^= 1;
  let released = 0;
  await assert.rejects(async () => {
    for await (const chunk of receiver.decryptStream(chunks(damaged), plain.length))
      released += chunk.length;
  });
  assert.equal(released, 0);
});
test('files reject truncation, reordering, replay across requests, trailing bytes and length mismatch', async () => {
  const plain = randomBytes(65536 + 12),
    sender = seal({}, keys.publicKey, { ...route, method: 'PUT' });
  const receiver = open(sender.envelope, keys.privateKey, { ...route, method: 'PUT' });
  const encrypted = await collect(sender.encryptStream(chunks(plain), plain.length));
  for (const altered of [
    encrypted.subarray(0, -1),
    encrypted.subarray(0, -20),
    Buffer.concat([encrypted, Buffer.from([1])]),
    Buffer.concat([encrypted.subarray(65556), encrypted.subarray(0, 65556)]),
  ])
    await assert.rejects(() => collect(receiver.decryptStream(chunks(altered), plain.length)));
  const different = open(
    seal({}, keys.publicKey, { ...route, method: 'PUT' }).envelope,
    keys.privateKey,
    { ...route, method: 'PUT' }
  );
  await assert.rejects(() => collect(different.decryptStream(chunks(encrypted), plain.length)));
  await assert.rejects(() => collect(receiver.decryptStream(chunks(encrypted), plain.length + 1)));
});
test('empty files require authenticated terminal frame; source length and limit enforced', async () => {
  const sender = seal({}, keys.publicKey, { ...route, method: 'PUT' }),
    receiver = open(sender.envelope, keys.privateKey, { ...route, method: 'PUT' });
  const encrypted = await collect(sender.encryptStream(chunks(Buffer.alloc(0)), 0));
  assert.equal(encrypted.length, 20);
  assert.deepEqual(await collect(receiver.decryptStream(chunks(encrypted), 0)), Buffer.alloc(0));
  await assert.rejects(() => collect(receiver.decryptStream(chunks(Buffer.alloc(0)), 0)));
  await assert.rejects(() =>
    collect(seal({}, keys.publicKey, route).encryptStream(chunks(Buffer.alloc(10)), 9))
  );
  await assert.rejects(() =>
    collect(seal({}, keys.publicKey, route).encryptStream(chunks(Buffer.alloc(10)), 11))
  );
  for (const count of [-1, 1.5, Infinity, 1073741825]) assert.throws(() => wireLength(count));
});

test('a failed response decryption permanently consumes the one-response channel', () => {
  const sender = seal({}, keys.publicKey, route);
  const valid = open(sender.envelope, keys.privateKey, route).response({ ok: true }, 200);
  assert.throws(() => sender.openResponse({ ...valid, tag: 'AAAAAAAAAAAAAAAAAAAAAA' }, 200));
  assert.throws(() => sender.openResponse(valid, 200), /response already consumed/);
});
