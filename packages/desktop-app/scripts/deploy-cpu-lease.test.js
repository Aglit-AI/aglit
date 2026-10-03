const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { releaseLocalHeavyDeployLease } = require('./deploy');

test('CPU release signals its wrapper while preserving the desktop artifact lock', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-desktop-cpu-lease-'));
  try {
    const artifactLock = path.join(root, 'desktop-app-deploy-darwin.lock');
    const signal = path.join(root, 'heavy-deploy-release.signal');
    fs.mkdirSync(artifactLock);
    fs.writeFileSync(path.join(artifactLock, 'owner.json'), JSON.stringify({ pid: process.pid }));
    assert.equal(releaseLocalHeavyDeployLease({ AGLIT_HEAVY_DEPLOY_RELEASE_SIGNAL_PATH: signal }), true);
    assert.equal(fs.readFileSync(signal, 'utf8'), 'desktop-local-build-complete\n');
    assert.equal(JSON.parse(fs.readFileSync(path.join(artifactLock, 'owner.json'))).pid, process.pid);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('unwrapped deploy needs no CPU release signal', () => {
  assert.equal(releaseLocalHeavyDeployLease({}), false);
});
