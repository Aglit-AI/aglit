#!/usr/bin/env node

const fs = require('fs');
const os = require('os');
const path = require('path');
const { resolveDevManagedDeviceId } = require('../../packages/desktop-app/scripts/dev-managed-device');
const { getDefaultDevUserDataPath } = require('../../packages/desktop-app/scripts/dev-user-data');

const DEFAULT_REGISTRY_PATH = path.resolve(
  __dirname,
  '..',
  '..',
  'packages',
  'pipeline-app', 'data', 'managed-device-registry.json'
);

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function resolveManagedDeviceDevPolicy(options = {}) {
  if ((options.platform || process.platform) !== 'darwin') {
    return null;
  }

  const userDataPath = options.userDataPath || process.env.AGLIT_DEV_USER_DATA_PATH ||
    getDefaultDevUserDataPath({ platform: 'darwin', homeDir: options.homeDir || os.homedir() });
  const registryPath = options.registryPath || DEFAULT_REGISTRY_PATH;

  try {
    const deviceId = resolveDevManagedDeviceId(userDataPath);
    if (!deviceId) return null;

    const registry = readJson(registryPath);
    const device = Array.isArray(registry)
      ? registry.find(candidate => String(candidate?.deviceId || '').trim() === deviceId)
      : null;
    const requireTwoFactor = device?.remoteAccess?.requireTwoFactor;
    if (typeof requireTwoFactor !== 'boolean') {
      return null;
    }

    return { deviceId, requireTwoFactor };
  } catch {
    return null;
  }
}

if (require.main === module) {
  const policy = resolveManagedDeviceDevPolicy();
  if (policy) {
    process.stdout.write(`${policy.deviceId}\t${policy.requireTwoFactor ? '1' : '0'}`);
  }
}

module.exports = { resolveManagedDeviceDevPolicy };
