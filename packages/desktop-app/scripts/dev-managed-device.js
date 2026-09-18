const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Routing claims must come from the key installed in the isolated development
// profile, never from the packaged application's inherited environment.
function resolveDevManagedDeviceId(userDataPath) {
  const keyPath = path.join(userDataPath, 'app-rsa-key.pem');
  if (!fs.existsSync(keyPath)) return '';
  const installed = crypto
    .createPublicKey(fs.readFileSync(keyPath))
    .export({ format: 'der', type: 'spki' });
  const registry = JSON.parse(
    fs.readFileSync(
      path.resolve(__dirname, '../../public-api/src/worker/managed-device-registry.json'),
      'utf8'
    )
  );
  const matches = registry.filter(
    device =>
      device.remoteAccess?.enabled !== false &&
      device.deviceIdentity?.publicKey &&
      crypto
        .createPublicKey(device.deviceIdentity.publicKey)
        .export({ format: 'der', type: 'spki' })
        .equals(installed)
  );
  return matches.length === 1 ? matches[0].deviceId : '';
}

module.exports = { resolveDevManagedDeviceId };
