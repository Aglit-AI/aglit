import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { readFileSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync, sign, webcrypto } from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';
import * as contract from '../../../../types/src/employee-task-delegation';

const require = createRequire(import.meta.url);
function load(filename: string, mocks: Record<string, unknown>) {
  const code = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const module = { exports: {} as any };
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    require: (name: string) => {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      if (name.startsWith('node:')) return require(name);
      throw Error(`Unexpected dependency: ${name}`);
    },
    Request,
    Response,
    Headers,
    URL,
    TextEncoder,
    atob,
    crypto: webcrypto,
    globalThis: { Request, crypto: webcrypto },
    process,
    console,
    Buffer,
  });
  return module.exports;
}
const pair = () =>
  generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
const source = pair(),
  target = pair(),
  outsider = pair();
const assignments = [
  {
    employeeId: 'sender',
    agentId: 'sender-agent',
    primaryLaptopDeviceId: 'source',
    additionalDeviceIds: [],
    primaryLaptopPublicKey: source.publicKey,
  },
  {
    employeeId: 'recipient',
    agentId: 'recipient-agent',
    primaryLaptopDeviceId: 'target',
    additionalDeviceIds: [],
    primaryLaptopPublicKey: target.publicKey,
  },
];
const scope = {
  version: 1,
  managerEmployeeId: 'sender',
  employeeId: 'recipient',
  sourceDeviceId: 'source',
  targetDeviceId: 'target',
  workspaceId: 'workspace',
  agentId: 'recipient-agent',
  requestId: 'signed-request',
};
const route = '/remote-access/api/agents/recipient-agent/tools/execute';
const body = { method: 'employee/capacity', delegation: scope };
const verifier = load(
  path.resolve('packages/public-api/src/worker/third-party-api/device-signature-auth.ts'),
  {
    '../managed-device-registry.json': {},
    // The global registry must never provide a fallback for a removed team key.
    '../managed-device-registry-types': {
      normalizeManagedDeviceRegistry: () => [
        { deviceId: 'source', deviceIdentity: { publicKey: source.publicKey } },
      ],
    },
  }
);
function signedHeaders(
  payload: unknown,
  key = source.privateKey,
  changes: Record<string, string> = {}
) {
  const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  const fields = {
    timestamp: new Date().toISOString(),
    nonce: 'nonce',
    deviceId: 'source',
    path: route,
    method: 'POST',
    ...changes,
  };
  const canonical = verifier.buildCanonicalThirdPartyDeviceRequest({
    ...fields,
    bodySha256: hash,
  });
  return {
    'x-aglit-device-id': fields.deviceId,
    'x-aglit-request-timestamp': fields.timestamp,
    'x-aglit-request-nonce': fields.nonce,
    'x-aglit-signed-path': fields.path,
    'x-aglit-body-sha256': hash,
    'x-aglit-request-signature': sign('RSA-SHA256', Buffer.from(canonical), key).toString('base64'),
  };
}
test('real RSA signature uses only installed team keys; rejects tampering, stale and removed keys', async () => {
  const input = (headers = signedHeaders(body), payload: unknown = body) => ({
    request: new Request('https://recipient.test' + route, {
      method: 'POST',
      headers,
    }),
    bodySha256: createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
    expectedPath: route,
    trustedPublicKeys: contract.employeeTeamPublicKeys(assignments),
    env: {},
  });
  assert.equal((await verifier.verifyThirdPartyDeviceRequest(input())).ok, true);
  for (const invalid of [
    input(signedHeaders(body, outsider.privateKey)),
    input(signedHeaders(body), { ...body, changed: true }),
    input(signedHeaders(body, source.privateKey, { path: '/another-route' })),
    input(signedHeaders(body, source.privateKey, { method: 'PUT' })),
    input(
      signedHeaders(body, source.privateKey, {
        timestamp: '2000-01-01T00:00:00Z',
      })
    ),
    input(signedHeaders(body, source.privateKey, { deviceId: 'unknown' })),
    { ...input(), trustedPublicKeys: new Map() },
  ]) {
    assert.equal((await verifier.verifyThirdPartyDeviceRequest(invalid)).ok, false);
  }
  assert.throws(() => contract.employeeTeamPublicKeys([...assignments, assignments[0]]));
  assert.throws(() =>
    contract.employeeTeamPublicKeys([
      assignments[0],
      { ...assignments[1], primaryLaptopPublicKey: source.publicKey },
    ])
  );
});

test('direct signed teammate admission needs no Worker or human principal; replay and wrong scope deny', async () => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'aglit-signed-team-'));
  try {
    await fs.writeFile(path.join(directory, 'app-rsa-key.pem'), target.privateKey);
    const authenticated = new WeakSet();
    const catalog = {
      devices: [],
    };
    const publicAuth = load(
      path.resolve('packages/public-api/src/worker/remote-access/employee-task-delegation-auth.ts'),
      {
        '@aglit-ai/types/employee-task-delegation': contract,
        '@aglit-ai/types/device-registration': { normalizeRegisteredDeviceCatalog: () => catalog },
        '../registered-device-catalog.json': {},
        '../generated-enterprise-workspaces.json': {
          workspaces: [{ workspaceId: 'workspace', deviceAssignments: assignments }],
        },
        '../third-party-api/device-signature-auth': verifier,
      }
    ).authenticateEmployeeRequest;
    const request = () =>
      new Request('https://recipient.test' + route, {
        method: 'POST',
        headers: signedHeaders(body),
        body: JSON.stringify(body),
      });
    const publicResult = await publicAuth(request(), {
      AGLIT_ARTIFACTS: { put: async () => ({}) },
    });
    assert.equal(publicResult.kind, 'capacity');
    assert.equal(publicResult.targetDeviceId, 'target');
    const publicReplay = await publicAuth(request(), {
      AGLIT_ARTIFACTS: { put: async () => null },
    });
    assert.equal(publicReplay.status, 409);
    const auth = load(
      path.resolve('packages/desktop-app/api/src/middleware/employee-task-delegation-auth.ts'),
      {
        '@aglit-ai/types/employee-task-delegation': contract,
        '@aglit-ai/types/device-registration': {
          normalizeRegisteredDeviceCatalog: () => catalog,
        },
        '../../../../public-api/src/worker/registered-device-catalog.json': {},
        '../../../../public-api/src/worker/third-party-api/device-signature-auth': verifier,
        tsyringe: {
          container: { resolve: () => ({ userDataPath: directory }) },
        },
        '../services/core/file-storage-manager': {},
        '../services/task/task-service': {},
        '../services/devices/employee-task-binding': {},
        '../services/asset/employee-file-transfer-scope': {},
        '../services/tool/tool-input-schema-validation': {},
        '../services/workspace/workspace-service': {
          getManagedWorkspaceDeviceAssignments: async (_: unknown, id: string) =>
            id === 'workspace' ? assignments : [],
        },
        './employee-task-principal': {
          authenticatedEmployeeRequests: authenticated,
        },
      }
    ).authenticateEmployeeTaskDelegation;
    const attempt = async (payload = body, headers = signedHeaders(payload)) => {
      const req = {
        method: 'POST',
        originalUrl: route,
        headers,
        body: payload,
      };
      const res = {
        code: 200,
        status(code: number) {
          this.code = code;
          return this;
        },
        json() {
          return this;
        },
      };
      await auth(req, res);
      return { code: res.code, authenticated: authenticated.has(req) };
    };
    assert.deepEqual(await attempt(), { code: 200, authenticated: true });
    assert.deepEqual(await attempt(), { code: 409, authenticated: false });
    assert.deepEqual(await attempt(body, signedHeaders(body, outsider.privateKey)), {
      code: 401,
      authenticated: false,
    });
    const wrongWorkspace = {
      ...body,
      delegation: { ...scope, workspaceId: 'other' },
    };
    assert.deepEqual(await attempt(wrongWorkspace), {
      code: 401,
      authenticated: false,
    });
    await fs.writeFile(path.join(directory, 'app-rsa-key.pem'), outsider.privateKey);
    assert.deepEqual(await attempt(), { code: 403, authenticated: false });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
