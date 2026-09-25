const { Buffer } = require('node:buffer');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { snapshotRemoteUi, verifyRemoteUi } = require('./verify-remote-ui.cjs');
function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'remote-ui-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'assets'));
  for (const name of ['index.html', 'chat.html']) {
    writeFileSync(
      path.join(root, name),
      '<script src="' +
        (name === 'index.html' ? '/remote-access/' : './') +
        'assets/current.js"></script>'
    );
  }
  writeFileSync(path.join(root, 'assets/current.js'), 'new UI');
  return root;
}
test('compares production against the pre-upload snapshot despite a later rebuild', async t => {
  const root = fixture(t);
  const snapshot = snapshotRemoteUi(root);
  writeFileSync(path.join(root, 'assets/current.js'), 'another build');
  assert.equal(snapshot.length, 1);
  await verifyRemoteUi(snapshot, {
    read: async url => {
      assert.equal(url, 'https://console.aglit.ai/remote-access/assets/current.js');
      return Buffer.from('new UI');
    },
  });
});
test('rejects stale assets and login/fallback HTML instead of declaring deployment complete', async t => {
  const snapshot = snapshotRemoteUi(fixture(t));
  for (const body of ['old UI', '<html>Login</html>', '']) {
    await assert.rejects(
      verifyRemoteUi(snapshot, { attempts: 1, read: async () => Buffer.from(body) }),
      /differs from build/
    );
  }
});
test('retries transient asset propagation but bounds persistent failure', async t => {
  const snapshot = snapshotRemoteUi(fixture(t));
  let calls = 0;
  await verifyRemoteUi(snapshot, {
    pause: async () => {},
    read: async () => {
      if (++calls < 3) throw new Error('HTTP 404');
      return Buffer.from('new UI');
    },
  });
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(
    verifyRemoteUi(snapshot, {
      pause: async () => {},
      read: async () => {
        calls++;
        throw new Error('HTTP 202');
      },
    }),
    /HTTP 202/
  );
  assert.equal(calls, 3);
});
test('fails closed on missing entry assets', t => {
  const root = fixture(t);
  writeFileSync(path.join(root, 'chat.html'), '<html>missing entry</html>');
  assert.throws(() => snapshotRemoteUi(root), /No UI entry assets/);
});
