'use strict';
// Regression for EFTO-503: a wedged smbfs session blocked stat/readdir forever, so the
// mount health loop never reported 'disconnected' and nothing remounted the share.
process.env.AGLIT_SMB_HEALTH_TIMEOUT_MS = '300';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { respondingDevice, sealMountPoint, setAsideStrandedWrites, releaseMountPoint } = require('../src/smb-project-mount.cjs');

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

// EFTO-503: Mike wrote a probe into the bare mount point during a reconnect gap; the
// remount hid it and the source never received it.
test('an unmounted, sealed mount point refuses writes', { skip: process.platform !== 'darwin' }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-seal-test-'));
  const mountPoint = path.join(root, 'aglit-smb-test');
  await fs.mkdir(mountPoint);
  try {
    await sealMountPoint(mountPoint, true);
    await assert.rejects(fs.writeFile(path.join(mountPoint, 'probe.md'), 'x'), { code: 'EPERM' });
    await assert.rejects(fs.mkdir(path.join(mountPoint, 'docs')), { code: 'EPERM' });
  } finally {
    await releaseMountPoint(mountPoint);
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('files stranded in a mount point are moved aside, never mounted over', { skip: process.platform !== 'darwin' }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-seal-test-'));
  const mountPoint = path.join(root, 'aglit-smb-test');
  await fs.mkdir(path.join(mountPoint, 'docs'), { recursive: true });
  await fs.writeFile(path.join(mountPoint, 'docs', 'probe.md'), 'kept');
  const logs = [];
  try {
    const aside = await setAsideStrandedWrites(mountPoint, message => logs.push(message));
    assert.ok(aside);
    assert.equal(await fs.readFile(path.join(aside, 'docs', 'probe.md'), 'utf8'), 'kept');
    assert.deepEqual(await fs.readdir(mountPoint), []);
    assert.match(logs[0], /moved to .*stranded/);
    assert.equal(await setAsideStrandedWrites(mountPoint, message => logs.push(message)), undefined);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
