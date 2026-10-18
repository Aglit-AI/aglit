import { createHash, createPublicKey, generateKeyPairSync, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeApiClient } from '../../packages/types/src/generated/runtime-api-types';
import registry from '../../packages/pipeline-app/data/managed-device-registry.json';
import { AGLIT_AGLIT_PACKAGE } from '../../packages/pipeline-app/workspaces/aglit/src/manifest';
import { createDesktopClient } from '../../packages/sdk/src/desktop-client';
import { createManagedDeviceRequestHeaders } from '../../packages/crypto/src/managed-device-request';

// Read actual candidate metadata and its existing database; never launch a task.
async function main() {
  const deviceId = process.argv[process.argv.indexOf('--device-id') + 1];
  const device = registry.find(entry => entry.deviceId === deviceId);
  if (!device) throw new Error('An exact registered --device-id is required');
  const assignment = AGLIT_AGLIT_PACKAGE.resources.deviceAssignments?.find(entry => entry.primaryLaptopDeviceId === deviceId);
  if (!assignment) throw new Error('The device has no Aglit employee assignment');
  const baseUrl = process.env.AGLIT_SDK_HTTP_BASE_URL || 'http://127.0.0.1:55217';
  const url = new URL(baseUrl);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password) {
    throw new Error('Candidate verification requires explicit localhost HTTP');
  }
  const userData = process.env.AGLIT_USER_DATA_PATH || path.join(os.homedir(),
    ...(process.platform === 'win32' ? ['AppData', 'Roaming'] : ['Library', 'Application Support']), 'Aglit AI (Dev)');
  const config = JSON.parse(readFileSync(path.join(userData, 'ipc', 'sdk-ipc.json'), 'utf8'));
  if (typeof config.token !== 'string' || !config.token) throw new Error('Local SDK credential is unavailable');
  const fingerprint = createHash('sha256').update(createPublicKey(readFileSync(path.join(userData, 'app-rsa-key.pem')))
    .export({ format: 'der', type: 'spki' })).digest('hex');
  if (fingerprint !== device.deviceIdentity.publicKeyFingerprint) throw new Error('Candidate identity does not match the registry');
  if (process.argv.includes('--register-workspace')) {
    const desktop = createDesktopClient({ baseUrl, headers: { 'x-aglit-sdk-authorization': config.token } });
    const registration = await desktop.POST('/agents/{agentId}/tools/execute', {
      params: { path: { agentId: 'root-agent' } },
      body: { jsonrpc: '2.0', id: randomUUID(), context: { agentId: 'root-agent', sessionId: 'codex-cli-aglit' },
        _meta: { sessionId: 'codex-cli-aglit' }, params: { name: 'p1_workspaces', arguments: {
          action: 'register_reference', sourceType: 'local_path',
          source: path.resolve('packages/pipeline-app/workspaces/aglit/dist/defaults'),
          packagePath: path.resolve('packages/pipeline-app/workspaces/aglit/dist/defaults'),
          scopeType: 'company', scopeId: 'aglit.ai', companyId: 'aglit.ai',
          x_aglit_ai_tool_reason: 'Configure employee workspace',
        } } },
    });
    const result = registration.data as { error?: unknown; result?: { isError?: boolean } } | null;
    if (!result?.result || result.error || result.result.isError) throw new Error('Candidate workspace registration failed');
  }
  const api = createRuntimeApiClient({ baseUrl, transport: async request => {
    const response = await fetch(request.url, {
      method: request.method, headers: { 'x-aglit-sdk-authorization': config.token },
      signal: AbortSignal.timeout(15000), redirect: 'error',
    });
    if (!response.ok) throw new Error(`${request.operationId} returned HTTP ${response.status}`);
    return response.json();
  } });
  const root = await api.execute('getAgent', { agentId: 'root-agent' });
  const employee = await api.execute('getAgent', { agentId: assignment.agentId });
  const expected = AGLIT_AGLIT_PACKAGE.resources.agents.find(agent => agent.id === assignment.agentId)!;
  if (root.agent?.name !== device.deviceName || employee.agent?.name !== device.deviceName) {
    throw new Error(`Runtime names do not match device ${device.deviceName}: root=${root.agent?.name}, employee=${employee.agent?.name}`);
  }
  if (employee.agent?.description !== expected.description || employee.agent?.shortDescription !== expected.shortDescription) {
    throw new Error('Runtime employee descriptions differ from the shared source profile');
  }
  let modelGatewayChecks: Record<string, unknown> | undefined;
  const gatewayIndex = process.argv.indexOf('--model-gateway-url');
  if (gatewayIndex >= 0) {
    const gateway = new URL(process.argv[gatewayIndex + 1]);
    const octets = gateway.hostname.split('.').map(Number);
    const privateHost = octets.length === 4 && octets.every(n => Number.isInteger(n) && n >= 0 && n <= 255) &&
      (octets[0] === 10 || (octets[0] === 192 && octets[1] === 168) ||
        (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31));
    if (gateway.protocol !== 'http:' || (gateway.hostname !== '127.0.0.1' && !privateHost) || gateway.username || gateway.password) {
      throw new Error('Gateway verification requires an explicit loopback or private candidate forward');
    }
    const target = new URL('/api/models/v1/models', gateway);
    const requestHeaders = (privateKey: string) => createManagedDeviceRequestHeaders({
      method: 'GET', signedPath: target.pathname, deviceId, privateKey,
      bodySha256: createHash('sha256').update('').digest('hex'),
    });
    const check = async (headers: Record<string, string>) => {
      const response = await fetch(target, { headers, redirect: 'error', signal: AbortSignal.timeout(30000) });
      await response.arrayBuffer();
      return response.status;
    };
    const key = readFileSync(path.join(userData, 'app-rsa-key.pem'), 'utf8');
    const validHeaders = requestHeaders(key);
    const unsigned = await check({});
    const invalidKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
    const wrongKey = await check(requestHeaders(invalidKey));
    const tampered = await check({ ...requestHeaders(key), 'x-aglit-body-sha256': '0'.repeat(64) });
    const authenticated = await check(validHeaders);
    const replay = await check(validHeaders);
    if (![401, 403].includes(unsigned) || ![401, 403].includes(wrongKey) || ![401, 403].includes(tampered) ||
        authenticated !== 200 || ![401, 403, 409].includes(replay)) {
      throw new Error(`Model gateway gate failed: ${JSON.stringify({ unsigned, wrongKey, tampered, authenticated, replay })}`);
    }
    modelGatewayChecks = { unsigned, wrongKey, tampered, authenticated, replay };
  }
  const Database = createRequire(import.meta.url)('better-sqlite3');
  const db = new Database(path.join(userData, 'storage-v2.sqlite'), { readonly: true, fileMustExist: true });
  let databaseTableCount: number;
  try { databaseTableCount = db.prepare("SELECT count(*) AS count FROM sqlite_master WHERE type = 'table'").get().count; }
  finally { db.close(); }
  console.log(JSON.stringify({ candidateChecksPassed: true, deviceId, deviceName: device.deviceName,
    agentId: assignment.agentId, rootAgentName: root.agent.name, employeeAgentName: employee.agent.name,
    shortDescription: employee.agent.shortDescription, description: employee.agent.description,
    sourcePromptSha256: createHash('sha256').update(expected.extendedSystemPrompt || '').digest('hex'),
    identityFingerprint: fingerprint, databaseTableCount, checkedAt: new Date().toISOString(),
    ...(modelGatewayChecks ? { modelGatewayChecks } : {}),
    distributedFeatureValidation: 'pending' }, null, 2));
}

main().catch(error => { console.error(error instanceof Error ? error.message : 'Candidate verification failed'); process.exitCode = 1; });
