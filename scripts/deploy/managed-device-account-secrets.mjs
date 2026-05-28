#!/usr/bin/env node

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  resolveAccountRoot,
  resolveAccountsPath,
  resolveSecretProjectId,
} from './managed-device-identity-secrets.mjs';

const DEFAULT_SECRET_PREFIX = 'aglit-managed-device-accounts';
const DEMO_ACCOUNT_EMAIL = 'allen@aglit.ai';
const repoRoot = path.resolve(new URL('../..', import.meta.url).pathname);
const defaultRegistryPath = path.join(
  repoRoot,
  'packages',
  'public-api',
  'src',
  'worker',
  'managed-device-registry.json'
);

const args = process.argv.slice(2);
const command = args[0] ?? '';

const usage = () => `Usage:
  managed-device-account-secrets.mjs download --tags canary
  managed-device-account-secrets.mjs upload --device-id <deviceId>
  managed-device-account-secrets.mjs check --tags canary

Options:
  --device-id <id[,id...]>  Select one or more managed devices.
  --tags <tag[,tag...]>     Select rollout-enabled managed devices by tag.
  --all                     Select every rollout-enabled managed device.
  --registry <path>         Managed device registry path.

Defaults:
  local accounts: ${path.join('packages', 'managed-devices', 'secrets', 'accounts', '<deviceId>', 'accounts.json')}
  GCP project: ${resolveSecretProjectId()}
  secret prefix: ${process.env.AGLIT_MANAGED_DEVICE_ACCOUNT_SECRET_PREFIX?.trim() || DEFAULT_SECRET_PREFIX}`;

const readOption = name => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] ?? '' : '';
};

const hasFlag = name => args.includes(name);

const splitCsv = value =>
  value
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);

const gcloudBin = () => process.env.GCLOUD_BIN?.trim() || 'gcloud';

const gcloud = (gcloudArgs, stdio = ['ignore', 'pipe', 'pipe']) =>
  execFileSync(gcloudBin(), gcloudArgs, {
    encoding: 'utf8',
    env: {
      ...process.env,
      CLOUDSDK_CORE_DISABLE_PROMPTS: '1',
    },
    stdio,
  });

const resolveAccountSecretPrefix = () =>
  process.env.AGLIT_MANAGED_DEVICE_ACCOUNT_SECRET_PREFIX?.trim() || DEFAULT_SECRET_PREFIX;

const resolveAccountSecretName = deviceId => `${resolveAccountSecretPrefix()}-${deviceId}`;

const ensureDir = target => {
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
};

const stableJson = value => {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
};

const shortHash = value =>
  crypto.createHash('sha256').update(stableJson(value)).digest('hex').slice(0, 12);

const parseJsonFile = filePath => JSON.parse(fs.readFileSync(filePath, 'utf8'));

const extractAccountEmails = payload => {
  const emails = new Set();
  const visitAccount = account => {
    if (!account || typeof account !== 'object') {
      return;
    }
    for (const key of ['email', 'username', 'login']) {
      if (typeof account[key] === 'string' && account[key].includes('@')) {
        emails.add(account[key].trim().toLowerCase());
      }
    }
  };

  if (Array.isArray(payload?.accounts)) {
    for (const account of payload.accounts) {
      visitAccount(account);
    }
  }
  if (payload?.accounts && typeof payload.accounts === 'object' && !Array.isArray(payload.accounts)) {
    for (const [email, account] of Object.entries(payload.accounts)) {
      if (email.includes('@')) {
        emails.add(email.trim().toLowerCase());
      }
      visitAccount(account);
    }
  }
  if (Array.isArray(payload?.providerAccounts)) {
    for (const account of payload.providerAccounts) {
      visitAccount(account);
    }
  }
  if (
    payload?.providerAccounts &&
    typeof payload.providerAccounts === 'object' &&
    !Array.isArray(payload.providerAccounts)
  ) {
    for (const [email, account] of Object.entries(payload.providerAccounts)) {
      if (email.includes('@')) {
        emails.add(email.trim().toLowerCase());
      }
      visitAccount(account);
    }
  }
  return emails;
};

const validateAccountPayload = (payload, deviceId, options = {}) => {
  const requireDemoAccount = options.requireDemoAccount === true;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(`Account secret payload for managed device "${deviceId}" must be an object.`);
  }
  if (typeof payload.deviceId === 'string' && payload.deviceId.trim() && payload.deviceId !== deviceId) {
    throw new Error(`Account secret payload deviceId mismatch for managed device "${deviceId}".`);
  }
  const accountEmails = extractAccountEmails(payload);
  if (requireDemoAccount && !accountEmails.has(DEMO_ACCOUNT_EMAIL)) {
    throw new Error(
      `Account secret payload for managed device "${deviceId}" must include ${DEMO_ACCOUNT_EMAIL}.`
    );
  }
  if (accountEmails.size === 0) {
    throw new Error(`Account secret payload for managed device "${deviceId}" must include at least one account.`);
  }
  return {
    accountCount: accountEmails.size,
    hasDemoAccount: accountEmails.has(DEMO_ACCOUNT_EMAIL),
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

const accessLatestAccountSecret = deviceId => {
  const projectId = resolveSecretProjectId();
  const secretName = resolveAccountSecretName(deviceId);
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

const writeAccountPayload = (deviceId, payload) => {
  const targetPath = resolveAccountsPath(deviceId);
  ensureDir(path.dirname(targetPath));
  fs.writeFileSync(targetPath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(targetPath, 0o600);
  return targetPath;
};

const uploadAccountPayload = (deviceId, payload) => {
  const secretName = resolveAccountSecretName(deviceId);
  const projectId = resolveSecretProjectId();
  ensureSecretExists(secretName);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-managed-device-accounts-'));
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
};

const readRegistry = registryPath => {
  const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
  if (!Array.isArray(registry)) {
    throw new Error(`Managed device registry is not an array: ${registryPath}`);
  }
  return registry
    .filter(device => device && typeof device === 'object' && device.rolloutEnabled === true)
    .map(device => ({
      deviceId: typeof device.deviceId === 'string' ? device.deviceId.trim() : '',
      deviceName: typeof device.deviceName === 'string' ? device.deviceName.trim() : '',
      platform: typeof device.platform === 'string' ? device.platform.trim() : '',
      tags: Array.isArray(device.tags) ? device.tags.map(tag => String(tag).trim()).filter(Boolean) : [],
      requireDemoAccount:
        Array.isArray(device.tags) && device.tags.map(tag => String(tag).trim()).includes('canary'),
    }))
    .filter(device => device.deviceId);
};

const selectDevices = () => {
  const selectedIds = new Set(splitCsv(readOption('--device-id')));
  const selectedTags = new Set(splitCsv(readOption('--tags')));
  const selectAll = hasFlag('--all');
  if (selectedIds.size === 0 && selectedTags.size === 0 && !selectAll) {
    throw new Error('Select managed devices with --device-id, --tags, or --all.');
  }

  const registryPath = path.resolve(readOption('--registry') || defaultRegistryPath);
  const devices = readRegistry(registryPath).filter(device => {
    if (selectedIds.size > 0 && !selectedIds.has(device.deviceId)) {
      return false;
    }
    if (selectedTags.size > 0 && !device.tags.some(tag => selectedTags.has(tag))) {
      return false;
    }
    return true;
  });
  if (devices.length === 0) {
    throw new Error('No managed devices matched the provided account secret selector.');
  }
  return { registryPath, devices };
};

const downloadDevice = device => {
  const payload = accessLatestAccountSecret(device.deviceId);
  const validation = validateAccountPayload(payload, device.deviceId, {
    requireDemoAccount: device.requireDemoAccount,
  });
  const localPath = writeAccountPayload(device.deviceId, payload);
  return {
    deviceId: device.deviceId,
    deviceName: device.deviceName,
    platform: device.platform,
    status: 'downloaded',
    localPath,
    secretName: resolveAccountSecretName(device.deviceId),
    accountCount: validation.accountCount,
    hasDemoAccount: validation.hasDemoAccount,
    payloadHash: shortHash(payload),
  };
};

const uploadDevice = device => {
  const localPath = resolveAccountsPath(device.deviceId);
  if (!fs.existsSync(localPath)) {
    throw new Error(`Missing local account payload for managed device "${device.deviceId}": ${localPath}`);
  }
  const payload = parseJsonFile(localPath);
  const validation = validateAccountPayload(payload, device.deviceId, {
    requireDemoAccount: device.requireDemoAccount,
  });
  uploadAccountPayload(device.deviceId, payload);
  return {
    deviceId: device.deviceId,
    deviceName: device.deviceName,
    platform: device.platform,
    status: 'uploaded',
    localPath,
    secretName: resolveAccountSecretName(device.deviceId),
    accountCount: validation.accountCount,
    hasDemoAccount: validation.hasDemoAccount,
    payloadHash: shortHash(payload),
  };
};

const checkDevice = device => {
  const localPath = resolveAccountsPath(device.deviceId);
  const localExists = fs.existsSync(localPath);
  let localPayload = null;
  let secretPayload = null;
  let secretError = '';

  if (localExists) {
    localPayload = parseJsonFile(localPath);
    validateAccountPayload(localPayload, device.deviceId, {
      requireDemoAccount: device.requireDemoAccount,
    });
  }
  try {
    secretPayload = accessLatestAccountSecret(device.deviceId);
    validateAccountPayload(secretPayload, device.deviceId, {
      requireDemoAccount: device.requireDemoAccount,
    });
  } catch (error) {
    secretError = error instanceof Error ? error.message : String(error);
  }

  const localHash = localPayload ? shortHash(localPayload) : '';
  const secretHash = secretPayload ? shortHash(secretPayload) : '';
  return {
    deviceId: device.deviceId,
    deviceName: device.deviceName,
    platform: device.platform,
    status: localPayload && secretPayload && localHash === secretHash ? 'synced' : 'needs-sync',
    localPath,
    secretName: resolveAccountSecretName(device.deviceId),
    localExists,
    secretExists: Boolean(secretPayload),
    localHash,
    secretHash,
    secretError: secretError ? 'secret-read-failed' : '',
  };
};

if (!['download', 'upload', 'check'].includes(command)) {
  console.error(usage());
  process.exit(1);
}

const { registryPath, devices } = selectDevices();
const handlers = {
  download: downloadDevice,
  upload: uploadDevice,
  check: checkDevice,
};
const results = devices.map(device => handlers[command](device));
const ok =
  command === 'check'
    ? results.every(result => result.status === 'synced')
    : results.every(result => result.status === `${command}ed`);

console.log(
  JSON.stringify(
    {
      ok,
      command,
      registryPath,
      accountRoot: resolveAccountRoot(),
      projectId: resolveSecretProjectId(),
      secretPrefix: resolveAccountSecretPrefix(),
      devices: results,
    },
    null,
    2
  )
);

if (!ok) {
  process.exitCode = 1;
}
