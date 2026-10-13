import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { generateKeyPairSync } from 'node:crypto';
const text = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const moduleUrl = (source) =>
  'data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source)).toString('base64');
const channelUrl = moduleUrl(await text('../../../../crypto/src/remote-channel-binding.ts'));
const cryptoSource = (await text('../../../../crypto/src/sealed-managed-device.ts')).replace(
  "'./remote-channel-binding'",
  JSON.stringify(channelUrl)
);
const cryptoUrl = moduleUrl(cryptoSource);
const cryptoApi = await import(cryptoUrl);
const managedSource = (await text('../../../../crypto/src/managed-device-request.ts')).replaceAll(
  "'./sealed-managed-device'",
  JSON.stringify(cryptoUrl)
);
const { signedManagedDeviceRequest, createManagedDeviceRequestHeaders } = await import(
  moduleUrl(managedSource)
);
const typesUrl = moduleUrl(await text('../../../../types/src/employee-task-delegation.ts'));
const signatureSource = (await text('../third-party-api/device-signature-auth.ts'))
  .replace(
    "import managedDeviceRegistryRaw from '../managed-device-registry.json';",
    'const managedDeviceRegistryRaw = {};'
  )
  .replace(
    /import \{[\s\S]*?\} from '\.\.\/managed-device-registry-types';/,
    'const normalizeManagedDeviceRegistry = () => []; type ManagedDeviceRegistryEntry = any;'
  );
const signatureUrl = moduleUrl(signatureSource);
const pair = () =>
  generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { format: 'pem', type: 'spki' },
    privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
  });
const sourceKey = pair(),
  targetKey = pair();
const fixture = {
  workspaces: [
    {
      employeeTeams: [{ managerDeviceId: 'source', icDeviceIds: ['target'] }],
      deviceAssignments: [
        {
          employeeId: 'manager',
          primaryLaptopDeviceId: 'source',
          primaryLaptopPublicKey: sourceKey.publicKey,
          agentId: 'manager-agent',
        },
        {
          employeeId: 'employee',
          managerEmployeeId: 'manager',
          primaryLaptopDeviceId: 'target',
          primaryLaptopPublicKey: targetKey.publicKey,
          agentId: 'target-agent',
        },
      ],
    },
  ],
};
const relaySource = (await text('./employee-task-delegation-auth.ts'))
  .replace("'@aglit-ai/crypto/sealed-managed-device'", JSON.stringify(cryptoUrl))
  .replace("'@aglit-ai/types/employee-task-delegation'", JSON.stringify(typesUrl))
  .replace("'../third-party-api/device-signature-auth'", JSON.stringify(signatureUrl))
  .replace(
    "import workspaces from '../generated-enterprise-workspaces.json';",
    'const workspaces=' + JSON.stringify(fixture) + ';'
  );
const { authenticateEmployeeRequest: authenticate } = await import(moduleUrl(relaySource));
const path = '/remote-access/api/agents/target-agent/tools/execute';
const requestOptions = {
  baseUrl: 'https://relay.invalid',
  deviceId: 'source',
  privateKey: sourceKey.privateKey,
  targetPublicKey: targetKey.publicKey,
  targetDeviceId: 'target',
  path,
  method: 'POST',
  body: { method: 'tools/call', params: { arguments: { secret: 'task-private-canary' } } },
};
const claims = () => {
  const nonces = new Set();
  return {
    AGLIT_ARTIFACTS: {
      put: async (key) => {
        if (nonces.has(key)) return null;
        nonces.add(key);
        return {};
      },
    },
  };
};

test('actual sender, relay signature verifier, destination and response roundtrip never expose task content', async () => {
  let captured;
  const result = await signedManagedDeviceRequest({
    ...requestOptions,
    fetchImpl: async (url, init) => {
      captured = new Request(url, init);
      assert.equal(init.body.includes('task-private-canary'), false);
      const relay = await authenticate(captured, claims());
      assert.equal(relay.targetDeviceId, 'target');
      assert.equal(relay.kind, 'task');
      const endpoint = cryptoApi.openManagedDeviceEnvelope(
        JSON.parse(relay.rawBody),
        targetKey.privateKey,
        { method: 'POST', path }
      );
      assert.deepEqual(endpoint.payload, requestOptions.body);
      return Response.json(endpoint.response({ result: 'private-output' }, 200));
    },
  });
  assert.deepEqual(result, { result: 'private-output' });
  const env = claims();
  assert.equal((await authenticate(captured, env)).targetDeviceId, 'target');
  assert.equal((await authenticate(captured, env)).status, 409);
});
test('no key, substituted response, bad signature, unregistered target and plaintext requests fail closed', async () => {
  let sent = false;
  await assert.rejects(
    () =>
      signedManagedDeviceRequest({
        ...requestOptions,
        targetPublicKey: undefined,
        fetchImpl: async () => {
          sent = true;
        },
      }),
    /enrolled/
  );
  assert.equal(sent, false);
  await assert.rejects(
    () =>
      signedManagedDeviceRequest({
        ...requestOptions,
        fetchImpl: async () => Response.json({ secret: 'plaintext' }),
      }),
    /Encrypted/
  );
  const mk = async (body, modify = () => {}) => {
    const raw = JSON.stringify(body);
    const { createHash } = await import('node:crypto');
    const headers = createManagedDeviceRequestHeaders({
      method: 'POST',
      signedPath: path,
      deviceId: 'source',
      privateKey: sourceKey.privateKey,
      bodySha256: createHash('sha256').update(raw).digest('hex'),
    });
    modify(headers);
    return authenticate(
      new Request('https://relay.invalid' + path, { method: 'POST', headers, body: raw }),
      claims()
    );
  };
  assert.equal((await mk(requestOptions.body)).status, 400);
  const sealed = cryptoApi.sealManagedDeviceEnvelope(requestOptions.body, targetKey.publicKey, {
    sourceDeviceId: 'source',
    targetDeviceId: 'target',
    agentId: 'target-agent',
    method: 'POST',
    path,
  }).envelope;
  assert.equal((await mk(sealed, (h) => (h['x-aglit-request-signature'] = 'AAAA'))).status, 401);
  assert.equal((await mk({ ...sealed, targetDeviceId: 'outside' })).status, 403);
  assert.equal((await mk({ ...sealed, path: path + '/wrong' })).status, 403);
});
