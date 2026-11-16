import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { authenticateEmployeeRequest } from './employee-task-delegation-auth';
import { enrolledComputerIdentity } from '../computer-identity';
import { createManagedDeviceRequestHeaders, sealManagedDeviceEnvelope } from '../../../../crypto/src/managed-device-request';

const sourceId = '11111111-1111-4111-8111-111111111111';
const targetId = '22222222-2222-4222-8222-222222222222';
const keys = () => {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    fingerprint: createHash('sha256').update(pair.publicKey.export({ type: 'spki', format: 'der' })).digest('hex') };
};
const source = keys(), target = keys();
function fixture() {
  const records = new Map<string, any>([
    [sourceId, { deviceId: sourceId, enabled: true, ownerUserId: 'fixture-owner', publicKey: source.publicKey, publicKeyFingerprint: source.fingerprint }],
    [targetId, { deviceId: targetId, enabled: true, ownerUserId: 'fixture-owner', publicKey: target.publicKey, publicKeyFingerprint: target.fingerprint }],
  ]);
  const consumed = new Set<string>();
  const personal = { teamId: 'personal', ownerUserId: 'fixture-owner', deviceIds: [sourceId, targetId] };
  const assignments = new Map([[sourceId, personal], [targetId, personal]]);
  const env: any = { SCOPED_REMOTE_DEVICES: { get: async (key: string) => records.get(decodeURIComponent(key.slice('workspace-device:global:device:'.length))) },
    TEAM_ACCESS_STATE: { idFromName: (name: string) => name, get: () => ({
      directory: async ({ deviceId }: { deviceId: string }) => assignments.has(deviceId) ? [assignments.get(deviceId)] : [],
    }) },
    AGLIT_ARTIFACTS: { put: async (key: string, _value: string, options: any) => {
      assert.deepEqual(options, { onlyIf: { etagDoesNotMatch: '*' } });
      if (consumed.has(key)) return null;
      consumed.add(key); return { etag: 'fixture' };
    } } };
  function request(path = '/remote-access/api/pipelines/native/admissions', employeeId?: string, reverse = false) {
    const sender = reverse ? targetId : sourceId, recipient = reverse ? sourceId : targetId;
    const sealed = sealManagedDeviceEnvelope({ untrustedRole: 'administrator', command: 'opaque fixture only' }, (reverse ? source : target).publicKey,
      { sourceDeviceId: sender, targetDeviceId: recipient, employeeId: employeeId ?? `pipeline-device:${recipient}`, method: 'POST', path });
    const rawBody = JSON.stringify(sealed.envelope);
    const headers = createManagedDeviceRequestHeaders({ method: 'POST', signedPath: path, deviceId: sender,
      privateKey: (reverse ? target : source).privateKey, bodySha256: createHash('sha256').update(rawBody).digest('hex') });
    return new Request('https://console.aglit.ai' + path, { method: 'POST', body: rawBody, headers });
  }
  return { records, consumed, assignments, personal, env, request };
}

test('a team move blocks previously signed owner Pipeline requests in both directions', async () => {
  const f = fixture();
  const requests = [f.request(), f.request(undefined, undefined, true)];
  const demo = { ...f.personal, teamId: 'demo', deviceIds: [targetId] };
  f.assignments.set(sourceId, { ...f.personal, deviceIds: [sourceId] });
  f.assignments.set(targetId, demo);
  for (const request of requests) {
    const result = await authenticateEmployeeRequest(request, f.env);
    assert.ok(result instanceof Response);
    assert.equal(result.status, 403);
  }
  assert.equal(f.consumed.size, 0);
  const reunited = { ...demo, deviceIds: [sourceId, targetId] };
  f.assignments.set(sourceId, reunited);
  f.assignments.set(targetId, reunited);
  const accepted = await authenticateEmployeeRequest(f.request(), f.env);
  assert.ok(accepted && !(accepted instanceof Response));
  assert.equal(accepted.kind, 'pipeline');
});

test('same-owner enabled endpoints relay only a signed opaque Pipeline envelope', async () => {
  const f = fixture(), request = f.request();
  const result = await authenticateEmployeeRequest(request, f.env);
  assert.ok(result && !(result instanceof Response));
  assert.equal(result.kind, 'pipeline'); assert.equal(result.targetDeviceId, targetId);
  assert.equal(result.rawBody, await request.clone().text());
  assert.equal(result.rawBody.includes('administrator'), false);
  assert.equal(f.consumed.size, 0);
  const duplicate = await authenticateEmployeeRequest(request.clone(), f.env);
  assert.deepEqual(duplicate, result);
  assert.equal(f.consumed.size, 0);
});

test('cancellation envelopes retain owner, signature and route checks without R2', async () => {
  const path = '/remote-access/api/pipelines/native/cancellations';
  const f = fixture(), request = f.request(path);
  const accepted = await authenticateEmployeeRequest(request.clone(), f.env);
  assert.ok(accepted && !(accepted instanceof Response));
  assert.equal(accepted.kind, 'pipeline');
  assert.deepEqual(await authenticateEmployeeRequest(request.clone(), f.env), accepted);
  assert.equal(f.consumed.size, 0);
  const denied = fixture(); denied.records.get(targetId).ownerUserId = 'other-owner';
  assert.equal((await authenticateEmployeeRequest(denied.request(path), denied.env) as Response).status, 403);
  assert.equal(denied.consumed.size, 0);
  const changed = fixture(), original = changed.request();
  assert.ok(await authenticateEmployeeRequest(new Request(original.url.replace('admissions', 'cancellations'),
    {method:'POST',headers:original.headers,body:await original.text()}), changed.env) instanceof Response);
  assert.equal(changed.consumed.size, 0);
});

test('owner metadata without enabled enrollment or the same owner never authorizes relay', async () => {
  for (const mutation of [
    (f: ReturnType<typeof fixture>) => f.records.delete(sourceId),
    (f: ReturnType<typeof fixture>) => f.records.delete(targetId),
    (f: ReturnType<typeof fixture>) => { f.records.get(sourceId).enabled = false; },
    (f: ReturnType<typeof fixture>) => { delete f.records.get(targetId).enabled; },
    (f: ReturnType<typeof fixture>) => { f.records.get(targetId).ownerUserId = 'other-owner'; },
    (f: ReturnType<typeof fixture>) => { f.records.get(sourceId).ownerUserId = { role: 'owner' }; },
  ]) {
    const f = fixture(); mutation(f);
    assert.equal((await authenticateEmployeeRequest(f.request(), f.env) as Response).status, 403);
    assert.equal(f.consumed.size, 0);
  }
});

test('signature, body, source-key and routing tampering fail before nonce reservation', async () => {
  for (const tamper of ['signature', 'body', 'path', 'query', 'rotated-key']) {
    const f = fixture(), original = f.request(), headers = new Headers(original.headers);
    let body = await original.text(), url = original.url;
    if (tamper === 'signature') headers.set('x-aglit-request-signature', 'invalid');
    if (tamper === 'body') body += ' ';
    if (tamper === 'path') url = url.replace('admissions', 'receipts');
    if (tamper === 'query') url += '?role=owner';
    if (tamper === 'rotated-key') f.records.get(sourceId).publicKey = target.publicKey;
    const result = await authenticateEmployeeRequest(new Request(url, { method: 'POST', body, headers }), f.env);
    assert.ok(result instanceof Response && result.status >= 400, tamper);
    assert.equal(f.consumed.size, 0);
  }
});

test('personal enrollment does not extend task/file routes or arbitrary agent sentinels', async () => {
  for (const [path, agent] of [
    ['/remote-access/api/agents/root-agent/tools/execute', 'root-agent'],
    ['/remote-access/api/pipelines/native/admissions', 'pipeline-device:other-device'],
  ]) {
    const f = fixture();
    const result = await authenticateEmployeeRequest(f.request(path, agent), f.env);
    assert.ok(result instanceof Response && result.status >= 400);
    assert.equal(f.consumed.size, 0);
  }
});

test('all owner Pipeline routes work without R2 and fail closed when enrollment is unavailable', async () => {
  const f = fixture();
  delete f.env.AGLIT_ARTIFACTS;
  for (const operation of ['authorizations', 'admissions', 'cancellations', 'receipts', 'logs', 'cli-acceptance', 'receipt-ready']) {
    const request = f.request('/remote-access/api/pipelines/native/' + operation);
    const result = await authenticateEmployeeRequest(request, f.env);
    assert.ok(result && !(result instanceof Response), operation);
    assert.deepEqual(await authenticateEmployeeRequest(request.clone(), f.env), result);
  }
  f.env.SCOPED_REMOTE_DEVICES.get = async () => { throw Error('fixture unavailable'); };
  assert.equal((await authenticateEmployeeRequest(f.request(), f.env) as Response).status, 503);
});

test('owner catalog enrollment is explicit and bounded while legacy lookup semantics stay unchanged', async () => {
  const f = fixture(); delete f.records.get(targetId).enabled;
  assert.ok(await enrolledComputerIdentity(f.env, targetId));
  assert.equal(await enrolledComputerIdentity(f.env, targetId, { requireEnabled: true }), undefined);
  f.records.get(targetId).enabled = true;
  assert.equal((await enrolledComputerIdentity(f.env, targetId, { requireEnabled: true }))?.publicKey, target.publicKey.trim());
  f.records.get(targetId).publicKeyFingerprint = '0'.repeat(64);
  assert.equal(await enrolledComputerIdentity(f.env, targetId, { requireEnabled: true }), undefined);
  f.records.get(targetId).publicKeyFingerprint = target.fingerprint;
  f.records.get(targetId).publicKey = '-----BEGIN PRIVATE KEY-----invalid';
  assert.equal(await enrolledComputerIdentity(f.env, targetId, { requireEnabled: true }), undefined);
});

test('CLI acceptance readback requires signed same-owner enabled endpoints', async () => {
  const route = '/remote-access/api/pipelines/native/cli-acceptance';
  const f = fixture(), request = f.request(route);
  const accepted = await authenticateEmployeeRequest(request, f.env);
  assert.ok(accepted && !(accepted instanceof Response));
  assert.equal(accepted.kind, 'pipeline');
  assert.equal(accepted.targetDeviceId, targetId);
  assert.deepEqual(await authenticateEmployeeRequest(request.clone(), f.env), accepted);
  assert.equal(f.consumed.size, 0);
  for (const mutation of [
    (g: ReturnType<typeof fixture>) => { g.records.get(sourceId).enabled = false; },
    (g: ReturnType<typeof fixture>) => { g.records.get(targetId).ownerUserId = 'other-owner'; },
    (g: ReturnType<typeof fixture>) => { g.records.get(sourceId).publicKey = target.publicKey; },
  ]) {
    const g = fixture(); mutation(g);
    assert.equal((await authenticateEmployeeRequest(g.request(route), g.env) as Response).status, 403);
    assert.equal(g.consumed.size, 0);
  }
  const wrongTarget = fixture();
  const rejected = await authenticateEmployeeRequest(wrongTarget.request(route, `pipeline-device:${sourceId}`), wrongTarget.env);
  assert.ok(rejected instanceof Response && rejected.status >= 400);
  assert.equal(wrongTarget.consumed.size, 0);
});
