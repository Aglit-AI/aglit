#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { isIP } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { runManagedDeviceGcloud } from './managed-device-gcloud-auth.mjs';

const DEFAULT_GCP_PROJECT_ID = 'peak-tide-473203-f4';
const DEFAULT_SECRET_PREFIX = 'aglit-managed-device-identity';
const repoRoot = path.resolve(new URL('../..', import.meta.url).pathname);

export const resolveManagedDevicesSecretsRoot = () => {
  const override = process.env.AGLIT_MANAGED_DEVICES_SECRETS_ROOT?.trim();
  if (override) return path.resolve(override);
  const current = path.join(repoRoot, 'packages', 'pipeline-app', 'secrets');
  // Source renames never move or silently replace an operator's credentials.
  const existing = [current, path.join(repoRoot, 'packages', 'pipeline', 'secrets'),
    path.join(repoRoot, 'packages', 'managed-devices', 'secrets')].filter(root => fs.existsSync(root));
  if (existing.length > 1) {
    throw new Error('Multiple Pipeline secret stores exist; select AGLIT_MANAGED_DEVICES_SECRETS_ROOT explicitly');
  }
  return existing[0] ?? current;
};

export const resolveIdentityRoot = () =>
  process.env.AGLIT_MANAGED_DEVICE_IDENTITY_ROOT?.trim()
    ? path.resolve(process.env.AGLIT_MANAGED_DEVICE_IDENTITY_ROOT.trim())
    : path.join(resolveManagedDevicesSecretsRoot(), 'identities');

export const resolveAccountRoot = () =>
  process.env.AGLIT_MANAGED_DEVICE_ACCOUNT_ROOT?.trim()
    ? path.resolve(process.env.AGLIT_MANAGED_DEVICE_ACCOUNT_ROOT.trim())
    : path.join(resolveManagedDevicesSecretsRoot(), 'accounts');

export const resolvePrivateKeyPath = (deviceId, identityRoot = resolveIdentityRoot()) =>
  path.join(identityRoot, deviceId, 'app-rsa-key.pem');

export const resolveAccountsPath = (deviceId, accountRoot = resolveAccountRoot()) =>
  path.join(accountRoot, deviceId, 'accounts.json');

export const derivePublicKeyPem = privateKeyPem =>
  crypto.createPublicKey(privateKeyPem).export({ type: 'spki', format: 'pem' }).toString();

export const derivePublicKeyFingerprint = publicKeyPem => {
  const der = crypto.createPublicKey(publicKeyPem).export({ type: 'spki', format: 'der' });
  return crypto.createHash('sha256').update(der).digest('hex');
};

export const resolveSecretProjectId = () =>
  process.env.AGLIT_MANAGED_DEVICE_SECRET_PROJECT?.trim() ||
  process.env.GCP_PROJECT_ID?.trim() ||
  DEFAULT_GCP_PROJECT_ID;

export const resolveSecretPrefix = () =>
  process.env.AGLIT_MANAGED_DEVICE_SECRET_PREFIX?.trim() || DEFAULT_SECRET_PREFIX;

export const resolveSecretName = deviceId => `${resolveSecretPrefix()}-${deviceId}`;

const gcloud = runManagedDeviceGcloud;

const ensureDir = target => {
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
};

export const writePrivateKey = (deviceId, privateKeyPem, identityRoot = resolveIdentityRoot()) => {
  const privateKeyPath = resolvePrivateKeyPath(deviceId, identityRoot);
  ensureDir(path.dirname(privateKeyPath));
  fs.writeFileSync(privateKeyPath, privateKeyPem, { mode: 0o600 });
  fs.chmodSync(privateKeyPath, 0o600);
  return privateKeyPath;
};

export const buildSecretPayload = ({ deviceId, privateKeyPem }) => {
  const publicKeyPem = derivePublicKeyPem(privateKeyPem);
  return {
    version: 1,
    deviceId,
    keyAlgorithm: 'RSA',
    keySize: 4096,
    privateKeyPem,
    publicKeyPem,
    publicKeyFingerprint: derivePublicKeyFingerprint(publicKeyPem),
    updatedAt: new Date().toISOString(),
  };
};

export const validateSecretPayload = ({
  payload,
  deviceId,
  expectedPublicKey = '',
  expectedPublicKeyFingerprint = '',
}) => {
  if (!payload || typeof payload !== 'object') {
    throw new Error(`Secret payload for managed device "${deviceId}" is not an object.`);
  }
  if (payload.deviceId !== deviceId) {
    throw new Error(`Secret payload deviceId mismatch for managed device "${deviceId}".`);
  }
  if (typeof payload.privateKeyPem !== 'string' || payload.privateKeyPem.trim().length === 0) {
    throw new Error(`Secret payload for managed device "${deviceId}" has no privateKeyPem.`);
  }

  const publicKeyPem = derivePublicKeyPem(payload.privateKeyPem);
  const publicKeyFingerprint = derivePublicKeyFingerprint(publicKeyPem);
  const registryPublicKeyFingerprint = expectedPublicKey
    ? derivePublicKeyFingerprint(expectedPublicKey)
    : '';
  const expectedFingerprint = expectedPublicKeyFingerprint || registryPublicKeyFingerprint;

  if (
    expectedPublicKeyFingerprint &&
    registryPublicKeyFingerprint &&
    expectedPublicKeyFingerprint !== registryPublicKeyFingerprint
  ) {
    throw new Error(`Registry public key metadata mismatch for managed device "${deviceId}".`);
  }
  if (expectedFingerprint && expectedFingerprint !== publicKeyFingerprint) {
    throw new Error(`Secret fingerprint mismatch for managed device "${deviceId}".`);
  }

  return {
    privateKeyPem: payload.privateKeyPem,
    publicKeyPem,
    publicKeyFingerprint,
  };
};

export const accessLatestIdentitySecret = deviceId => {
  const projectId = resolveSecretProjectId();
  const secretName = resolveSecretName(deviceId);
  const raw = gcloud([
    'secrets',
    'versions',
    'access',
    'latest',
    `--secret=${secretName}`,
    `--project=${projectId}`,
  ]);
  return JSON.parse(raw);
};

export const restorePrivateKeyFromSecret = ({
  deviceId,
  expectedPublicKey = '',
  expectedPublicKeyFingerprint = '',
  identityRoot = resolveIdentityRoot(),
}) => {
  const payload = accessLatestIdentitySecret(deviceId);
  const identity = validateSecretPayload({
    payload,
    deviceId,
    expectedPublicKey,
    expectedPublicKeyFingerprint,
  });
  const privateKeyPath = writePrivateKey(deviceId, identity.privateKeyPem, identityRoot);
  return {
    ...identity,
    privateKeyPath,
    secretName: resolveSecretName(deviceId),
    projectId: resolveSecretProjectId(),
  };
};

// An enrolled guest carries the registered identity. A new deployer checkout
// can recover that same key over SSH without creating a replacement identity.
export const restorePrivateKeyFromGuest = ({
  deviceId,
  host,
  guest,
  vmName,
  expectedPublicKey = '',
  expectedPublicKeyFingerprint = '',
  identityRoot = resolveIdentityRoot(),
  runner = spawnSync,
}) => {
  if (!expectedPublicKey && !expectedPublicKeyFingerprint) {
    throw new Error(
      `Registered identity is required before restoring device "${deviceId}" from a guest.`
    );
  }
  if (!/^[a-zA-Z0-9_.:@-]+$/.test(host) ||
      (vmName !== undefined
        ? typeof vmName !== 'string' || !vmName.trim() || vmName.length > 255 || /[\x00-\x1f\x7f]/.test(vmName)
        : !/^[a-zA-Z0-9_.:-]+$/.test(guest))) {
    throw new Error(`Invalid managed SSH target for device "${deviceId}".`);
  }
  const quote = value => `'${String(value).replaceAll("'", "'\\''")}'`;
  const jumpHost = process.env.AGLIT_MANAGED_SSH_JUMP_HOST?.trim();
  if (vmName !== undefined) {
    // Registry DNS names identify the physical host. Resolve this exact VM on
    // that host, using the same Tart IP protocol as the managed deploy helper.
    let address;
    try {
      const result = runner('ssh', [
        ...(jumpHost ? ['-J', jumpHost] : []),
        '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', host,
        `PATH="$HOME/.local/bin:$PATH" tart ip ${quote(vmName)}`,
      ], {
        encoding: 'utf8', timeout: 25_000, maxBuffer: 4096,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (result.status === 0) address = result.stdout?.trim();
    } catch {
      // Transport errors may contain remote output; expose only a fixed error.
    }
    if (!address || !isIP(address)) {
      throw new Error(`Existing guest address is unavailable for device "${deviceId}".`);
    }
    guest = address;
  }
  const keyPath = '/Users/admin/Library/Application Support/Aglit AI/app-rsa-key.pem';
  const guestCommand = `cat ${quote(keyPath)}`;
  const endpoint = isIP(guest) === 6 ? `[${guest}]` : guest;
  const hostCommand = `ssh -T -o BatchMode=yes -o ConnectTimeout=10 admin@${endpoint} ${quote(guestCommand)}`;
  let result;
  try {
    result = runner(
      'ssh',
      [
        ...(jumpHost ? ['-J', jumpHost] : []),
        '-o',
        'BatchMode=yes',
        '-o',
        'ConnectTimeout=15',
        host,
        hostCommand,
      ],
      {
        encoding: 'utf8',
        timeout: 25_000,
        maxBuffer: 64 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
  } catch {
    throw new Error(`Existing guest identity is unavailable for device "${deviceId}".`);
  }
  if (result.status !== 0 || !result.stdout?.includes('PRIVATE KEY')) {
    throw new Error(`Existing guest identity is unavailable for device "${deviceId}".`);
  }
  const identity = validateSecretPayload({
    payload: { deviceId, privateKeyPem: result.stdout },
    deviceId,
    expectedPublicKey,
    expectedPublicKeyFingerprint,
  });
  return {
    ...identity,
    privateKeyPath: writePrivateKey(deviceId, identity.privateKeyPem, identityRoot),
  };
};

const ensureSecretExists = secretName => {
  const projectId = resolveSecretProjectId();
  try {
    gcloud(['secrets', 'describe', secretName, `--project=${projectId}`]);
  } catch {
    gcloud([
      'secrets',
      'create',
      secretName,
      `--project=${projectId}`,
      '--replication-policy=automatic',
    ]);
  }
};

export const uploadPrivateKeyToSecret = ({ deviceId, privateKeyPem }) => {
  const secretName = resolveSecretName(deviceId);
  const projectId = resolveSecretProjectId();
  ensureSecretExists(secretName);

  const payload = buildSecretPayload({ deviceId, privateKeyPem });
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-managed-device-secret-'));
  const tempFile = path.join(tempDir, `${deviceId}.json`);
  try {
    fs.writeFileSync(tempFile, JSON.stringify(payload, null, 2), { mode: 0o600 });
    gcloud([
      'secrets',
      'versions',
      'add',
      secretName,
      `--project=${projectId}`,
      `--data-file=${tempFile}`,
    ]);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  return {
    secretName,
    projectId,
    publicKeyFingerprint: payload.publicKeyFingerprint,
  };
};

export const generatePrivateKeyPem = () =>
  crypto.generateKeyPairSync('rsa', {
    modulusLength: 4096,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicExponent: 65537,
  }).privateKey;
