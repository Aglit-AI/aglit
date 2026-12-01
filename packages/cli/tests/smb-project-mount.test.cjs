'use strict';
// Regression for EFTO-503: a wedged smbfs session blocked stat/readdir forever, so the
// mount health loop never reported 'disconnected' and nothing remounted the share.
process.env.AGLIT_SMB_HEALTH_TIMEOUT_MS = '300';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const { respondingDevice } = require('../src/smb-project-mount.cjs');

test('a responding volume reports its device', async () => {
  assert.equal(await respondingDevice(os.tmpdir(), { list: true }), (await fs.stat(os.tmpdir())).dev);
});

test('a volume that errors (ENOTCONN) is reported dead', async () => {
  assert.equal(await respondingDevice('/nonexistent-aglit-smb-probe', { list: true }), undefined);
});

test('a volume whose listing hangs is reported dead within the timeout', async () => {
  const readdir = fs.readdir;
  fs.readdir = () => new Promise(() => {});
  try {
    const started = Date.now();
    assert.equal(await respondingDevice(os.tmpdir(), { list: true }), undefined);
    assert.ok(Date.now() - started < 2000);
  } finally {
    fs.readdir = readdir;
  }
});
