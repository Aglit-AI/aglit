'use strict';
require('reflect-metadata');
require('tsx/cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CodexNativeControlService } = require('./codex-native-control-service.ts');
const { COMPUTER_APP_ICONS } = require('@aglit-ai/types');

async function projectIcon(appId, streamType, resolvedIcon) {
  const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-native-icons-'));
  const snapshots = [];
  const service = new CodexNativeControlService({
    publish: async (_context, snapshot) => snapshots.push(snapshot),
    record: async () => {},
    focusChromeTab: async () => ({ success: true }),
    resolveAppIcon: async () => resolvedIcon,
    onError: error => { throw error; },
  });
  const target = { key: 'cua:app:123', streamId: 'codex-window-123', appId,
    appName: 'App', windowId: '123', windowName: 'Window', streamType };
  service.browser = { observe: () => ({ targets: [target] }) };
  try {
    const projection = await service.project({ employeeId: 'employee', sessionId: 'session',
      sessionPath, invocationId: 'test' }, { targets: new Map() },
      { id: 'action', arguments: { title: 'Inspect app' }, result: {} }, Date.now());
    return { projection, snapshots };
  } finally {
    fs.rmSync(sessionPath, { recursive: true, force: true });
  }
}

test('native app result and stream preserve the resolved application icon', async () => {
  const icon = 'data:image/png;base64,Y2FsY3VsYXRvcg==';
  const { projection, snapshots } = await projectIcon('com.apple.calculator', 'app', icon);
  assert.equal(projection.metadata.appIcon, icon);
  assert.equal(projection.result._meta.appIcon, icon);
  assert.equal(snapshots[0].appIcon, icon);
});

test('Chrome result and stream use the browser app icon rather than platform branding', async () => {
  const { projection, snapshots } = await projectIcon('com.google.Chrome', 'browser', null);
  assert.equal(projection.metadata.appIcon, COMPUTER_APP_ICONS.chrome);
  assert.equal(snapshots[0].appIcon, COMPUTER_APP_ICONS.chrome);
});

test('missing native icon retains the same nonempty fallback in result and stream', async () => {
  const { projection, snapshots } = await projectIcon('unknown.app', 'app', null);
  assert.equal(typeof projection.metadata.appIcon, 'string');
  assert.ok(projection.metadata.appIcon.length > 0);
  assert.equal(snapshots[0].appIcon, projection.metadata.appIcon);
});
