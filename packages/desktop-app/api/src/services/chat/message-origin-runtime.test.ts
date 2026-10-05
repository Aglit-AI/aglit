import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
import { buildMessageOrigin } from './message-origin';
import { parseEmployeeTaskRequest } from '../../../../../types/src/employee-task-delegation';

const require = createRequire(import.meta.url);
const context = { agentId: 'agle', sessionId: 'source-chat' };
const scope = {
  version: 1, managerEmployeeId: 'mike', employeeId: 'miki',
  sourceDeviceId: 'managed-device', targetDeviceId: 'recipient-device',
  workspaceId: 'workspace', agentId: 'miki', originSessionId: 'source-chat',
  employeeTaskId: 'et-' + 'a'.repeat(40), requestId: 'request',
};
function resolver(config: Record<string, unknown>, readFails = false) {
  const storageClass = class {};
  const taskClass = class {};
  const mocks: Record<string, unknown> = {
    'fs/promises': { readFile: async () => {
      if (readFails) throw new Error('Unavailable source session');
      return JSON.stringify(config);
    } },
    tsyringe: { container: { resolve: (token: unknown) => token === storageClass
      ? {} : { getTask: async () => null } } },
    '../core/file-storage-manager': { FileStorageManager: storageClass },
    '../task/task-service': { TaskService: taskClass },
    '../remote/remote-access-service': { getDeviceId: () => 'hardware-device' },
    './session-path-resolver': { resolveSessionPath: () => '/owned/source-chat' },
    './message-origin': { buildMessageOrigin },
  };
  const code = ts.transpileModule(readFileSync(new URL('./message-origin-runtime.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} as any };
  vm.runInNewContext(code, { module, exports: module.exports, require: (name: string) => {
    if (Object.hasOwn(mocks, name)) return mocks[name];
    if (name === 'path') return require(name);
    throw new Error('Unexpected dependency: ' + name);
  } });
  return module.exports.resolveMessageOrigin;
}
const config = { agentId: 'agle', workspaceId: 'workspace', title: 'Source chat' };
const request = (senderOrigin: unknown) => ({ method: 'tools/call', params: {
  name: 'p1_task', arguments: { action: 'create', name: 'Acceptance' },
}, delegation: { ...scope, senderOrigin } });

test('verified managed identity survives strict outgoing origin validation when hardware differs', async () => {
  const resolve = resolver(config);
  const oldOrigin = await resolve(context);
  assert.equal(oldOrigin.deviceId, 'hardware-device');
  assert.throws(() => parseEmployeeTaskRequest(request(oldOrigin)), /Invalid sending conversation origin/);
  const origin = await resolve(context, scope.sourceDeviceId);
  assert.equal(origin.deviceId, scope.sourceDeviceId);
  assert.equal(parseEmployeeTaskRequest(request(origin)).delegation.senderOrigin?.deviceId, scope.sourceDeviceId);
});
test('signing identity does not invent a source for another agent or unavailable session', async () => {
  assert.equal(await resolver({ ...config, agentId: 'another-agent' })(context, scope.sourceDeviceId), undefined);
  assert.equal(await resolver(config, true)(context, scope.sourceDeviceId), undefined);
  assert.equal(await resolver(config)(undefined, scope.sourceDeviceId), undefined);
});
test('strict contract still rejects mismatched source and unknown signed origin fields', async () => {
  const origin = await resolver(config)(context, scope.sourceDeviceId);
  assert.throws(() => parseEmployeeTaskRequest(request({ ...origin, deviceId: 'other-device' })));
  assert.throws(() => parseEmployeeTaskRequest(request({ ...origin, extra: true })));
});
