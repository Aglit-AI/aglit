const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const esbuild = require('esbuild');

test('native activation ignores unanswered retries and preserves connected or working owners', async () => {
  let sessions = Array.from({ length: 6 }, (_, index) => ({ sessionId: `retry-${index}`, hasAnswer: false }));
  let providers = [], residents = [];
  class RemoteDesktopWebRtcService {}
  const modules = {
    fs, path,
    tsyringe: { container: { resolve(type) {
      assert.equal(type, RemoteDesktopWebRtcService);
      return { listActiveSessions: () => sessions };
    } } },
    '../../utils/path-manager': { PathManager: {} },
    '../chat/chat-orchestrator-service': {
      getActiveProviderInvocations: () => providers,
      getResidentProviderInvocations: () => residents,
      getActiveToolCount: () => 0,
    },
    '../core/desktop/remote-desktop-webrtc-service': { RemoteDesktopWebRtcService },
    '../task/task-service': { TaskService: class {} },
  };
  const load = (file, dependencies) => {
    const module = { exports: {} };
    const code = esbuild.transformSync(fs.readFileSync(file, 'utf8'), { loader: 'ts', format: 'cjs' }).code;
    vm.runInNewContext(code, { module, exports: module.exports, process, setTimeout,
      require(name) { return dependencies ? dependencies[name] ?? (() => { throw Error(name); })() : require(name); } });
    return module.exports;
  };
  const { getRuntimeDrainStatus } = load(path.join(__dirname, 'deployment-continuity.ts'), modules);
  const { createComputerUseUpdateControl } = load(path.join(__dirname, '../../../../electron/computer-use-update.ts'));
  const control = createComputerUseUpdateControl({ root: '/unused', profile: '/unused', installation: {},
    pid: 42, status: async () => ({}), drain: getRuntimeDrainStatus, quit() {} });
  assert.equal((await control('update-status')).busy, false);
  sessions.push({ sessionId: 'answered', hasAnswer: true });
  assert.equal((await control('update-status')).busy, true);
  sessions = [{ sessionId: 'unknown' }];
  assert.equal((await control('update-status')).busy, true);
  sessions = [];
  providers = [{ streamId: 'running', status: 'running' }];
  assert.equal((await control('update-status')).busy, true);
  providers = [];
  residents = [{ streamId: 'physical-owner', status: 'ended' }];
  assert.equal((await control('update-status')).busy, true);
});
