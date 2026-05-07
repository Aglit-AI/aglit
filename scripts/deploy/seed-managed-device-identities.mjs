#!/usr/bin/env node

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repoRoot = path.resolve(new URL('../..', import.meta.url).pathname);
const registryPath = path.join(
  repoRoot,
  'packages',
  'public-api',
  'src',
  'worker',
  'managed-device-registry.json'
);
const identityRoot = process.env.AGLIT_MANAGED_DEVICE_IDENTITY_ROOT?.trim()
  ? path.resolve(process.env.AGLIT_MANAGED_DEVICE_IDENTITY_ROOT.trim())
  : path.join(os.homedir(), '.aglit-ai', 'managed-device-identities');

const registryRaw = fs.readFileSync(registryPath, 'utf8');
const registry = JSON.parse(registryRaw);

if (!Array.isArray(registry)) {
  throw new Error(`Managed device registry is not an array: ${registryPath}`);
}

const flattenRegistryDevices = entries =>
  entries.flatMap(entry => {
    if (!entry || typeof entry !== 'object') {
      return [];
    }
    if (Array.isArray(entry.devices)) {
      return entry.devices.filter(device => device && typeof device === 'object');
    }
    return [entry];
  });

const derivePublicKeyFingerprint = publicKeyPem => {
  const der = crypto.createPublicKey(publicKeyPem).export({ type: 'spki', format: 'der' });
  return crypto.createHash('sha256').update(der).digest('hex');
};

const ensureDir = target => {
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
};

const resolvePrivateKeyPath = deviceId =>
  path.join(identityRoot, deviceId, 'app-rsa-key.pem');

const loadOrCreateIdentity = deviceId => {
  const privateKeyPath = resolvePrivateKeyPath(deviceId);
  ensureDir(path.dirname(privateKeyPath));

  let privateKeyPem = '';
  if (fs.existsSync(privateKeyPath)) {
    privateKeyPem = fs.readFileSync(privateKeyPath, 'utf8');
  } else {
    const generated = crypto.generateKeyPairSync('rsa', {
      modulusLength: 4096,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicExponent: 65537,
    });
    privateKeyPem = generated.privateKey;
    fs.writeFileSync(privateKeyPath, privateKeyPem, { mode: 0o600 });
  }

  const publicKeyPem = crypto
    .createPublicKey(privateKeyPem)
    .export({ type: 'spki', format: 'pem' })
    .toString();
  const fingerprint = derivePublicKeyFingerprint(publicKeyPem);

  return {
    privateKeyPath,
    publicKeyPem,
    fingerprint,
  };
};

let updated = false;
const summaries = [];

for (const device of flattenRegistryDevices(registry)) {
  const deviceId =
    typeof device?.deviceId === 'string' && device.deviceId.trim().length > 0
      ? device.deviceId.trim()
      : '';
  const rolloutEnabled = device?.desktopRollout?.enabled === true;
  if (!deviceId || !rolloutEnabled) {
    continue;
  }

  const identity = loadOrCreateIdentity(deviceId);
  const nextIdentity = {
    keyAlgorithm: 'RSA',
    keySize: 4096,
    publicKey: identity.publicKeyPem,
    publicKeyFingerprint: identity.fingerprint,
  };

  const currentIdentity = device?.deviceIdentity ?? null;
  if (
    !currentIdentity ||
    currentIdentity.keyAlgorithm !== nextIdentity.keyAlgorithm ||
    currentIdentity.keySize !== nextIdentity.keySize ||
    currentIdentity.publicKey !== nextIdentity.publicKey ||
    currentIdentity.publicKeyFingerprint !== nextIdentity.publicKeyFingerprint
  ) {
    device.deviceIdentity = nextIdentity;
    updated = true;
  }

  summaries.push({
    deviceId,
    deviceName: device?.deviceName ?? deviceId,
    fingerprint: identity.fingerprint,
    privateKeyPath: identity.privateKeyPath,
  });
}

if (updated) {
  fs.writeFileSync(registryPath, `${JSON.stringify(registry, null, 2)}\n`);
}

console.log(
  JSON.stringify(
    {
      registryPath,
      identityRoot,
      updated,
      devices: summaries,
    },
    null,
    2
  )
);
