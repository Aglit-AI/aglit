const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const deployScript = fs.readFileSync(
  path.join(__dirname, 'deploy-remote-windows-app.sh'),
  'utf8'
);
const managedDeviceRegistry = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, '../../packages/public-api/src/worker/managed-device-registry.json'),
    'utf8'
  )
);

test('managed Windows VM deploy prefers a verified host public key over guest password fallback', () => {
  assert.match(
    deployScript,
    /if \[\[ "\$PASSWORD_SOURCE" == "guest-password-fallback" \]\] &&[\s\S]*?-o BatchMode=yes[\s\S]*?-o PreferredAuthentications=publickey[\s\S]*?-o PasswordAuthentication=no[\s\S]*?"\$SSH_HOST"[\s\S]*?AGLIT_PUBLICKEY_READY[\s\S]*?PASSWORD=""[\s\S]*?PASSWORD_SOURCE="verified-publickey"/
  );
  assert.match(
    deployScript,
    /if \[\[ -n "\$PASSWORD" \]\]; then[\s\S]*?SSH_CMD=\(sshpass[\s\S]*?else[\s\S]*?SSH_CMD=\(ssh /
  );
});

test('Eglit deploys to its physical Windows host instead of a nonexistent Hyper-V guest', () => {
  const eglit = managedDeviceRegistry.find(device => device.deviceId === 'ecc0ab8810cb1ebf');
  assert.ok(eglit);
  assert.equal(eglit.runtimeTarget, 'host');
  assert.equal(eglit.rolloutHostDns, 'allens-windows.tailnet.ts.net');
  assert.equal('vmName' in eglit, false);
});
