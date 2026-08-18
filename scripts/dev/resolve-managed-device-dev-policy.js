#!/usr/bin/env node

const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_REGISTRY_PATH = path.resolve(
  __dirname,
  '..',
  '..',
  'packages',
  'public-api',
  'src',
  'worker',
  'managed-device-registry.json'
);

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function resolveManagedDeviceDevPolicy(options = {}) {
  if ((options.platform || process.platform) !== 'darwin') {
    return null;
  }

  const appSupport = path.join(options.homeDir || os.homedir(), 'Library', 'Application Support');
  const prodSettingsPath =
    options.prodSettingsPath || path.join(appSupport, 'Aglit AI', 'system-settings.json');
  const registryPath = options.registryPath || DEFAULT_REGISTRY_PATH;

  try {
    const prodSettings = readJson(prodSettingsPath)?.settings || {};
    const deviceId = String(prodSettings.remoteAccessDeviceId || '').trim();
    if (prodSettings.runInVirtualMachine !== true || !deviceId) {
      return null;
    }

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
