#!/usr/bin/env node

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  derivePublicKeyFingerprint,
  derivePublicKeyPem,
  generatePrivateKeyPem,
  resolvePrivateKeyPath,
  restorePrivateKeyFromSecret,
  uploadPrivateKeyToSecret,
  writePrivateKey,
} from './managed-device-identity-secrets.mjs';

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

const args = process.argv.slice(2);
const hasFlag = name => args.includes(name);
const readOption = name => {
  const index = args.indexOf(name);
  if (index < 0) {
    return '';
  }
  return args[index + 1] ?? '';
};
const rotate = hasFlag('--rotate');
const uploadSecrets = hasFlag('--upload-secrets') || rotate;
const restoreSecrets = hasFlag('--restore-secrets');
const selectedDeviceIds = new Set(
  args
    .flatMap((arg, index) => (arg === '--device-id' ? [args[index + 1] ?? ''] : []))
    .flatMap(value => value.split(','))
    .map(value => value.trim())
    .filter(Boolean)
);
const selectedTags = new Set(
  (readOption('--tags') || '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean)
);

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
    return [entry];
  });

const ensureDir = target => {
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
};

const loadOrCreateIdentity = deviceId => {
  const privateKeyPath = resolvePrivateKeyPath(deviceId, identityRoot);
  ensureDir(path.dirname(privateKeyPath));

  let privateKeyPem = '';
  let source = 'local';
  if (!rotate && fs.existsSync(privateKeyPath)) {
    privateKeyPem = fs.readFileSync(privateKeyPath, 'utf8');
  } else if (!rotate && restoreSecrets) {
    const restored = restorePrivateKeyFromSecret({ deviceId, identityRoot });
    privateKeyPem = restored.privateKeyPem;
    source = 'secret';
  } else {
    privateKeyPem = generatePrivateKeyPem();
    source = rotate ? 'rotated' : 'generated';
  }

  const publicKeyPem = derivePublicKeyPem(privateKeyPem);
  const fingerprint = derivePublicKeyFingerprint(publicKeyPem);
  const secret =
    uploadSecrets && privateKeyPem
      ? uploadPrivateKeyToSecret({ deviceId, privateKeyPem })
      : null;
  if (!fs.existsSync(privateKeyPath) || rotate || source === 'generated') {
    writePrivateKey(deviceId, privateKeyPem, identityRoot);
  }

  return {
    privateKeyPath,
    publicKeyPem,
    fingerprint,
    source,
    secretName: secret?.secretName ?? '',
    secretProjectId: secret?.projectId ?? '',
  };
};

let updated = false;
const summaries = [];

for (const device of flattenRegistryDevices(registry)) {
  const deviceId =
    typeof device?.deviceId === 'string' && device.deviceId.trim().length > 0
      ? device.deviceId.trim()
      : '';
  const rolloutEnabled = device?.rolloutEnabled === true;
  if (!deviceId || !rolloutEnabled) {
    continue;
  }
  if (selectedDeviceIds.size > 0 && !selectedDeviceIds.has(deviceId)) {
    continue;
  }
  if (
    selectedTags.size > 0 &&
    !(Array.isArray(device?.tags) && device.tags.some(tag => selectedTags.has(tag)))
  ) {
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
    source: identity.source,
    secretName: identity.secretName,
    secretProjectId: identity.secretProjectId,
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
      rotated: rotate,
      uploadedSecrets: uploadSecrets,
      updated,
      devices: summaries,
    },
    null,
    2
  )
);
