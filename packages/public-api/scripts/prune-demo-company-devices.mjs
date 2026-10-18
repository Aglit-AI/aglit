#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PACKAGE_DIR = path.resolve(__dirname, '..');
const REGISTRY_PATH = path.resolve(PACKAGE_DIR, '../pipeline-app/data/managed-device-registry.json');

const registry = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8'));
const registryEntries = Array.isArray(registry) ? registry : [];

const registryDevices = registryEntries.flatMap(entry => {
  if (!entry || typeof entry !== 'object') {
    return [];
  }
  if (Array.isArray(entry.devices)) {
    return entry.devices.filter(device => device && typeof device === 'object');
  }
  return [entry];
});

const allowedDevices = [];
const companyScopes = new Set();

for (const device of registryDevices) {
  if (device?.deviceName !== 'Demo Mac' && device?.deviceName !== 'Demo Windows') {
    continue;
  }
  if (typeof device.deviceId === 'string' && device.deviceId.trim()) {
    allowedDevices.push({
      deviceId: device.deviceId.trim(),
      deviceName: device.deviceName,
      ownerUserId: device?.remoteAccess?.ownerUserId?.trim?.() || '',
    });
  }
  const workspaces = device?.desktopRollout?.workspaces;
  for (const workspace of Array.isArray(workspaces) ? workspaces : []) {
    if (typeof workspace?.companyId === 'string' && workspace.companyId.trim()) {
      companyScopes.add(workspace.companyId.trim());
    }
  }
}

const allowedDeviceIds = new Set(allowedDevices.map(device => device.deviceId));
const ownerUserIds = new Set(
  allowedDevices.map(device => device.ownerUserId).filter(value => typeof value === 'string' && value)
);

if (allowedDeviceIds.size === 0) {
  console.error('No Demo Mac / Demo Windows devices found in managed-device-registry.json');
  process.exit(1);
}

const runWrangler = wranglerArgs => {
  if (process.platform === 'win32') {
    return execFileSync('pnpm.cmd', ['exec', 'wrangler', ...wranglerArgs], {
      cwd: PACKAGE_DIR,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  }
  const shellArgs = ['pnpm', 'exec', 'wrangler', ...wranglerArgs]
    .map(value => `'${String(value).replace(/'/g, `'\\''`)}'`)
    .join(' ');
  return execFileSync('/bin/zsh', ['-lc', shellArgs], {
    cwd: PACKAGE_DIR,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
};

const parseJsonOutput = output => {
  const trimmed = String(output || '').trim();
  if (!trimmed) {
    return null;
  }
  const arrayIndex = trimmed.indexOf('[');
  const objectIndex = trimmed.indexOf('{');
  const startIndex =
    arrayIndex === -1
      ? objectIndex
      : objectIndex === -1
        ? arrayIndex
        : Math.min(arrayIndex, objectIndex);
  if (startIndex === -1) {
    throw new Error(`Unable to parse JSON output: ${trimmed}`);
  }
  return JSON.parse(trimmed.slice(startIndex));
};

const kvList = (binding, prefix) =>
  parseJsonOutput(
    runWrangler(['kv', 'key', 'list', '--binding', binding, '--remote', '--prefix', prefix])
  ) ?? [];

const kvGet = (binding, key) => runWrangler(['kv', 'key', 'get', '--binding', binding, '--remote', key]);
const kvPut = (binding, key, value) =>
  runWrangler(['kv', 'key', 'put', '--binding', binding, '--remote', key, value]);
const kvDelete = (binding, key) =>
  runWrangler(['kv', 'key', 'delete', '--binding', binding, '--remote', key]);

let deletedScoped = 0;
for (const companyId of companyScopes) {
  const prefix = `workspace-device:scope:company:${companyId}:device:`;
  const entries = kvList('SCOPED_REMOTE_DEVICES', prefix);
  for (const entry of entries) {
    const key = entry?.name ? String(entry.name) : '';
    const deviceId = decodeURIComponent(key.slice(prefix.length)).trim();
    if (!deviceId || allowedDeviceIds.has(deviceId)) {
      continue;
    }
    kvDelete('SCOPED_REMOTE_DEVICES', key);
    console.log(`deleted SCOPED_REMOTE_DEVICES ${key}`);
    deletedScoped += 1;
  }
}

let deletedGlobal = 0;
for (const entry of kvList('SCOPED_REMOTE_DEVICES', 'workspace-device:global:device:')) {
  const key = entry?.name ? String(entry.name) : '';
  const deviceId = decodeURIComponent(key.slice('workspace-device:global:device:'.length)).trim();
  if (!deviceId || allowedDeviceIds.has(deviceId)) {
    continue;
  }
  kvDelete('SCOPED_REMOTE_DEVICES', key);
  console.log(`deleted SCOPED_REMOTE_DEVICES ${key}`);
  deletedGlobal += 1;
}

let updatedUserTunnels = 0;
for (const ownerUserId of ownerUserIds) {
  const raw = kvGet('USER_TUNNELS', ownerUserId);
  if (!raw) {
    continue;
  }
  const parsed = JSON.parse(raw);
  const devices = Array.isArray(parsed.devices) ? parsed.devices : [];
  const nextDevices = devices.filter(
    device => typeof device?.deviceId === 'string' && allowedDeviceIds.has(device.deviceId.trim())
  );
  if (nextDevices.length === devices.length) {
    continue;
  }
  kvPut(
    'USER_TUNNELS',
    ownerUserId,
    JSON.stringify({
      ...parsed,
      devices: nextDevices,
    })
  );
  console.log(`updated USER_TUNNELS ${ownerUserId} keep=${nextDevices.map(device => device.deviceId).join(',')}`);
  updatedUserTunnels += 1;
}

console.log(
  JSON.stringify(
    {
      allowedDeviceIds: Array.from(allowedDeviceIds.values()),
      companyScopes: Array.from(companyScopes.values()),
      deletedScoped,
      deletedGlobal,
      updatedUserTunnels,
    },
    null,
    2
  )
);
