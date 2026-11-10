const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const fixture = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, 'private-folder-sync-policy.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText, { module: fixture, exports: fixture.exports });
const { folderSyncExchangeTimeoutMs } = fixture.exports;

test('folder exchange survives the ordinary gateway deadline and retains a bounded deadline', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), folderSyncExchangeTimeoutMs('POST', '/agents/original/folder-sync/exchange', 30000));
  t.mock.timers.tick(45000);
  assert.equal(controller.signal.aborted, false);
  t.mock.timers.tick(30000);
  assert.equal(controller.signal.aborted, true);
});

test('only folder exchange POST changes the existing route deadline', () => {
  for (const prefix of ['/', '/remote-access/api/']) {
    assert.equal(folderSyncExchangeTimeoutMs('POST', prefix + 'agents/original/folder-sync/exchange?deviceId=original', 15000), 75000);
  }
  for (const [method, route] of [
    ['GET', '/agents/original/folder-sync/exchange'],
    ['POST', '/agents/original/folder-sync/run'],
    ['POST', '/agents/original/folder-sync/exchange/other'],
    ['POST', '/chats/original/voice/offer'],
  ]) assert.equal(folderSyncExchangeTimeoutMs(method, route, 30000), 30000);
});
