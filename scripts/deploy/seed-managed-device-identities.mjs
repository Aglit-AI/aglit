#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import {
  derivePublicKeyFingerprint,
  derivePublicKeyPem,
  generatePrivateKeyPem,
  resolveIdentityRoot,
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
const identityRoot = resolveIdentityRoot();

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
const stageRotation = hasFlag('--stage-rotation');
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

// Rotation is a coordinated trust cutover: the gateway embeds registry public keys.
// Stage first when a gateway/runtime cutover is not yet authorized. This mode never
// changes active local keys, the registry, Secret Manager latest, or a running guest.
if (stageRotation) {
  if (!rotate || selectedDeviceIds.size !== 1 || selectedTags.size ||
      hasFlag('--upload-secrets') || restoreSecrets) {
    throw new Error('--stage-rotation requires --rotate and exactly one --device-id, without secret or tag flags.');
  }
  const [deviceId] = selectedDeviceIds;
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(deviceId)) {
    throw new Error('Invalid rotation device ID.');
  }
  const matches = registry.filter(device => device?.deviceId === deviceId && device.rolloutEnabled === true);
  if (matches.length !== 1 || !matches[0].deviceIdentity?.publicKey) {
    throw new Error('Rotation requires exactly one enabled registry device with an existing public key.');
  }
  const device = matches[0];
  const currentFingerprint = derivePublicKeyFingerprint(device.deviceIdentity.publicKey);
  if (currentFingerprint !== device.deviceIdentity.publicKeyFingerprint) {
    throw new Error('Current registry identity fingerprint mismatch.');
  }
  const activeKeyPath = resolvePrivateKeyPath(deviceId, identityRoot);
  if (fs.existsSync(activeKeyPath) &&
      derivePublicKeyFingerprint(derivePublicKeyPem(fs.readFileSync(activeKeyPath, 'utf8'))) !== currentFingerprint) {
    throw new Error('Active local key does not match the current registry; reconcile before staging.');
  }
  const stagedRoot = path.join(identityRoot, '.rotations');
  const stagedDeviceRoot = path.join(stagedRoot, deviceId);
  const stagedKeyPath = resolvePrivateKeyPath(deviceId, stagedRoot);
  const manifestPath = path.join(stagedDeviceRoot, 'rotation.json');
  fs.mkdirSync(stagedRoot, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(stagedRoot).isSymbolicLink()) throw new Error('Rotation staging must not be a symlink.');
  let manifest;
  if (fs.existsSync(stagedDeviceRoot)) {
    if (fs.lstatSync(stagedDeviceRoot).isSymbolicLink()) throw new Error('Rotation device staging must not be a symlink.');
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const candidateFingerprint = derivePublicKeyFingerprint(derivePublicKeyPem(fs.readFileSync(stagedKeyPath, 'utf8')));
    if (manifest.deviceId !== deviceId || manifest.currentFingerprint !== currentFingerprint ||
        manifest.candidateFingerprint !== candidateFingerprint || candidateFingerprint === currentFingerprint) {
      throw new Error('Existing staged rotation does not match the active identity.');
    }
  } else {
    fs.mkdirSync(stagedDeviceRoot, { mode: 0o700 });
    try {
      const privateKeyPem = generatePrivateKeyPem();
      const publicKey = derivePublicKeyPem(privateKeyPem);
      const candidateFingerprint = derivePublicKeyFingerprint(publicKey);
      fs.writeFileSync(stagedKeyPath, privateKeyPem, { flag: 'wx', mode: 0o600 });
      const candidateRegistryEntry = {
        ...device,
        deviceIdentity: { keyAlgorithm: 'RSA', keySize: 4096, publicKey, publicKeyFingerprint: candidateFingerprint },
      };
      fs.writeFileSync(path.join(stagedDeviceRoot, 'registry-entry.json'),
        `${JSON.stringify(candidateRegistryEntry, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
      manifest = {
        version: 1, deviceId, currentFingerprint, candidateFingerprint,
        state: 'staged-only', createdAt: new Date().toISOString(),
        requiresGatewayRegistryDeployment: true,
      };
      fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      fs.rmSync(stagedDeviceRoot, { recursive: true, force: true });
      throw error;
    }
  }
  console.log(JSON.stringify({
    deviceId, currentFingerprint: manifest.currentFingerprint,
    candidateFingerprint: manifest.candidateFingerprint, state: 'staged-only',
    activeIdentityUnchanged: true, requiresGatewayRegistryDeployment: true,
  }, null, 2));
  process.exit(0);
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
