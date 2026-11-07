const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');

// Explicit local development routing; authorization still belongs to enrollment.
function resolveDevManagedDeviceId(userDataPath, env = process.env) {
  if (!env.AGLIT_DEV_SQUAD_CONFIG) return '';
  const config = JSON.parse(fs.readFileSync(env.AGLIT_DEV_SQUAD_CONFIG, 'utf8'));
  const installed = crypto.createPublicKey(fs.readFileSync(path.join(userDataPath, 'app-rsa-key.pem')))
    .export({format:'der',type:'spki'});
  const matches = (config.devices || []).filter(device => device.publicKey &&
    crypto.createPublicKey(device.publicKey).export({format:'der',type:'spki'}).equals(installed));
  if (matches.length !== 1 || typeof matches[0].deviceId !== 'string' || !matches[0].deviceId.trim())
    throw Error('Set up this development device with its installed key and explicit device ID');
  return matches[0].deviceId.trim();
}
module.exports = {resolveDevManagedDeviceId};
