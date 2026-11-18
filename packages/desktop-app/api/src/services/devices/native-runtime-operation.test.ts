import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareNativeRuntimeOperation } from './native-runtime-operation';

const target = 'registered-peer';
const list = { operationId: 'listAgents', pathParams: {}, query: {}, stream: false };
test('native peer descriptors retain canonical method and path', () => {
  const request = prepareNativeRuntimeOperation(list, target);
  assert.equal(request.method, 'GET');
  assert.equal(request.path, '/agents');
  assert.equal(request.stream, false);
});
test('native peer descriptors reject URL, header and unknown operation injection', () => {
  for (const change of [{ url: 'https://example.com' }, { headers: {} }, { operationId: '__proto__' }, { operationId: 'unknown' }])
    assert.throws(() => prepareNativeRuntimeOperation({ ...list, ...change }, target));
});
test('native peer descriptors cannot invoke local settings or the forwarding adapter recursively', () => {
  assert.throws(() => prepareNativeRuntimeOperation({ ...list, operationId: 'updateUserSettings' }, target));
  assert.throws(() => prepareNativeRuntimeOperation({ ...list, operationId: 'requestNativeWorkspace' }, target));
  assert.throws(() => prepareNativeRuntimeOperation({ ...list, operationId: 'streamNativeWorkspace' }, target));
});
test('native peer descriptors require exact canonical route parameters', () => {
  assert.throws(() => prepareNativeRuntimeOperation({ ...list, pathParams: { employeeId: 'foreign' } }, target));
  assert.throws(() => prepareNativeRuntimeOperation({ ...list, operationId: 'getAgentDevices' }, target));
  const request = prepareNativeRuntimeOperation({ ...list, operationId: 'getAgentDevices', pathParams: { employeeId: 'peer/employee' } }, target);
  assert.equal(request.path, '/agents/peer%2Femployee/devices');
});
test('native peer descriptors reject hidden routing, malformed values and GET bodies', () => {
  for (const query of [{ unexpected: 'x' }, { deviceId: 'another-peer' }, { deviceId: [target, target] }, { deviceId: '\n' }])
    assert.throws(() => prepareNativeRuntimeOperation({ ...list, query }, target));
  assert.throws(() => prepareNativeRuntimeOperation({ ...list, body: {} }, target));
  assert.throws(() => prepareNativeRuntimeOperation({ ...list, stream: 'true' }, target));
});
