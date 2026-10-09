const { test } = require('node:test');
const assert = require('node:assert/strict');
const { supportsManagedDeploymentEntry } = require('../../packages/desktop-app/scripts/deploy.js');

test('native Windows may produce only an explicitly Windows build-only payload', () => {
  assert.equal(supportsManagedDeploymentEntry({ platform: 'win32', buildOnly: true, managedOs: 'win' }), true);
  for (const options of [
    { platform: 'win32', buildOnly: false, managedOs: 'win' },
    { platform: 'win32', buildOnly: true, managedOs: null },
    { platform: 'win32', buildOnly: true, managedOs: 'mac' },
    { platform: 'win32', buildOnly: true, managedOs: 'linux' },
    { platform: 'linux', buildOnly: true, managedOs: 'win' },
  ]) assert.equal(supportsManagedDeploymentEntry(options), false);
});

test('the existing Mac rollout entrypoint keeps live and build-only support', () => {
  for (const buildOnly of [true, false]) {
    for (const managedOs of [null, 'mac', 'win']) {
      assert.equal(supportsManagedDeploymentEntry({ platform: 'darwin', buildOnly, managedOs }), true);
    }
  }
});
