#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PACKAGE_DIR = path.resolve(__dirname, '..');

const args = process.argv.slice(2);
const readArg = name => {
  const index = args.indexOf(name);
  return index >= 0 ? (args[index + 1] ?? '').trim() : '';
};

const deviceId = readArg('--device-id');
const deviceName = readArg('--device-name');
const fast = args.includes('--fast');

if (!deviceId) {
  console.error(
    'Usage: node update-managed-device-tunnel.mjs --device-id <id> [--device-name <name>]'
  );
  process.exit(1);
}

const startedAt = Date.now();
const logTiming = (name, start, details = '') => {
  const elapsedMs = Date.now() - start;
  const totalMs = Date.now() - startedAt;
  console.log(
    `[timing] scope=managed-device-tunnel-sync name=${name} elapsedMs=${elapsedMs} totalMs=${totalMs}${details ? ` details=${details}` : ''}`
  );
};

const runWrangler = wranglerArgs => {
  const wranglerStartedAt = Date.now();
  const label = wranglerArgs.slice(0, 5).join(':');
  let output;
  if (process.platform === 'win32') {
    output = execFileSync('pnpm.cmd', ['exec', 'wrangler', ...wranglerArgs], {
      cwd: PACKAGE_DIR,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    logTiming(`wrangler:${label}`, wranglerStartedAt);
    return output;
  }
  const shellArgs = ['pnpm', 'exec', 'wrangler', ...wranglerArgs]
    .map(value => `'${String(value).replace(/'/g, `'\\''`)}'`)
    .join(' ');
  output = execFileSync('/bin/zsh', ['-lc', shellArgs], {
    cwd: PACKAGE_DIR,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  logTiming(`wrangler:${label}`, wranglerStartedAt);
  return output;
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

const kvList = prefix =>
  parseJsonOutput(
    runWrangler([
      'kv',
      'key',
      'list',
      '--binding',
      'SCOPED_REMOTE_DEVICES',
      '--remote',
      '--prefix',
      prefix,
    ])
  ) ?? [];

const kvGet = key =>
  runWrangler(['kv', 'key', 'get', '--binding', 'SCOPED_REMOTE_DEVICES', '--remote', key]);

const kvGetOptional = key => {
  try {
    const output = kvGet(key);
    return output || null;
  } catch (error) {
    const stderr = String(error?.stderr || '');
    const stdout = String(error?.stdout || '');
    if (stderr.includes('404: Not Found') || stdout.includes('404: Not Found')) {
      return null;
    }
    throw error;
  }
};

const kvPut = (key, value) =>
  runWrangler(['kv', 'key', 'put', '--binding', 'SCOPED_REMOTE_DEVICES', '--remote', key, value]);

const userTunnelGet = key =>
  runWrangler(['kv', 'key', 'get', '--binding', 'USER_TUNNELS', '--remote', key]);
const userTunnelPut = (key, value) =>
  runWrangler(['kv', 'key', 'put', '--binding', 'USER_TUNNELS', '--remote', key, value]);
const SCOPED_REMOTE_DEVICE_BY_DEVICE_INDEX_PREFIX = 'workspace-device:index:device:';
const SCOPED_REMOTE_DEVICE_SCOPE_INDEX_PREFIX = 'workspace-device:index:scope:';
const GLOBAL_REMOTE_DEVICE_LIST_INDEX_KEY = 'workspace-device:index:global:devices';

const scopedRemoteDeviceByDeviceIndexKey = value =>
  `${SCOPED_REMOTE_DEVICE_BY_DEVICE_INDEX_PREFIX}${encodeURIComponent(value)}`;

const scopedRemoteDeviceScopeIndexKey = (scopeType, scopeId) =>
  `${SCOPED_REMOTE_DEVICE_SCOPE_INDEX_PREFIX}${scopeType}:${encodeURIComponent(scopeId)}:devices`;

const normalizeOptionalString = value =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : '';

const isRemoteDeviceRecord = value =>
  Boolean(value) &&
  typeof value === 'object' &&
  normalizeOptionalString(value.deviceId) &&
  normalizeOptionalString(value.deviceName);

const parseRemoteDeviceList = raw => {
  if (!raw) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.devices) ? parsed.devices.filter(isRemoteDeviceRecord) : [];
  } catch {
    return [];
  }
};

const readDeviceIndex = value => {
  const raw = kvGetOptional(scopedRemoteDeviceByDeviceIndexKey(value));
  if (!raw) {
    return {};
  }
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
};

const upsertScopedRemoteDeviceIndexes = record => {
  if (!isRemoteDeviceRecord(record) || !record.scopeType || !record.scopeId) {
    return;
  }
  const index = readDeviceIndex(record.deviceId);
  const nextScopedDevices = (Array.isArray(index.scopedDevices) ? index.scopedDevices : []).filter(
    device =>
      !(
        device?.deviceId === record.deviceId &&
        device?.scopeType === record.scopeType &&
        device?.scopeId === record.scopeId
      )
  );
  nextScopedDevices.push(record);
  kvPut(
    scopedRemoteDeviceByDeviceIndexKey(record.deviceId),
    JSON.stringify({
      version: 1,
      deviceId: record.deviceId,
      scopedDevices: nextScopedDevices,
      ...(isRemoteDeviceRecord(index.globalDevice) ? { globalDevice: index.globalDevice } : {}),
      updatedAt: nowIso,
    })
  );

  const scopeKey = scopedRemoteDeviceScopeIndexKey(record.scopeType, record.scopeId);
  const scopeDevices = parseRemoteDeviceList(kvGetOptional(scopeKey));
  const nextScopeDevices = scopeDevices.filter(device => device.deviceId !== record.deviceId);
  nextScopeDevices.push(record);
  kvPut(
    scopeKey,
    JSON.stringify({
      version: 1,
      scopeType: record.scopeType,
      scopeId: record.scopeId,
      devices: nextScopeDevices,
      updatedAt: nowIso,
    })
  );
};

const upsertGlobalRemoteDeviceIndexes = record => {
  if (!isRemoteDeviceRecord(record)) {
    return;
  }
  const index = readDeviceIndex(record.deviceId);
  kvPut(
    scopedRemoteDeviceByDeviceIndexKey(record.deviceId),
    JSON.stringify({
      version: 1,
      deviceId: record.deviceId,
      scopedDevices: Array.isArray(index.scopedDevices) ? index.scopedDevices : [],
      globalDevice: record,
      updatedAt: nowIso,
    })
  );

  const globalDevices = parseRemoteDeviceList(kvGetOptional(GLOBAL_REMOTE_DEVICE_LIST_INDEX_KEY));
  const nextGlobalDevices = globalDevices.filter(device => device.deviceId !== record.deviceId);
  nextGlobalDevices.push(record);
  kvPut(
    GLOBAL_REMOTE_DEVICE_LIST_INDEX_KEY,
    JSON.stringify({ version: 1, devices: nextGlobalDevices, updatedAt: nowIso })
  );
};

const suffix = `device:${deviceId}`;
const prefixes = [
  'workspace-device:scope:company:',
  'workspace-device:scope:organization:',
  'workspace-device:scope:team:',
  'workspace-device:global:device:',
];

const nowIso = new Date().toISOString();
let updates = 0;
const ownerRecords = new Map();

if (fast) {
  const fastStartedAt = Date.now();
  const globalKey = `workspace-device:global:device:${deviceId}`;
  const rawGlobal = kvGetOptional(globalKey);
  if (rawGlobal) {
    const parsed = JSON.parse(rawGlobal);
    const next = {
      ...parsed,
      ...(deviceName ? { deviceName } : {}),
      enabled: true,
      lastSeen: nowIso,
      lastUpdated: nowIso,
    };
    kvPut(globalKey, JSON.stringify(next));
    upsertGlobalRemoteDeviceIndexes(next);
    if (parsed?.ownerUserId && typeof parsed.ownerUserId === 'string') {
      ownerRecords.set(parsed.ownerUserId, {
        ownerUserId: parsed.ownerUserId,
        ownerEmail: parsed.ownerEmail,
        platform: parsed.platform,
        deviceName: deviceName || parsed.deviceName,
      });
    }
    console.log(`updated SCOPED_REMOTE_DEVICES ${globalKey}`);
    updates += 1;
    logTiming('fast-global-record-sync', fastStartedAt, `updates=${updates}`);
  } else {
    console.warn(`fast tunnel sync could not find global record for ${deviceId}; falling back to full scoped sync`);
  }
}

if (!fast || updates === 0) {
  for (const prefix of prefixes) {
    const listPrefix = prefix.endsWith(':') ? prefix : `${prefix}`;
    const entries = kvList(listPrefix);
    for (const entry of entries) {
      if (!entry?.name || !String(entry.name).endsWith(suffix)) {
        continue;
      }
      const raw = kvGet(entry.name);
      if (!raw) {
        continue;
      }
      const parsed = JSON.parse(raw);
      const next = {
        ...parsed,
        ...(deviceName ? { deviceName } : {}),
        enabled: true,
        lastSeen: nowIso,
        lastUpdated: nowIso,
      };
      kvPut(entry.name, JSON.stringify(next));
      if (entry.name.startsWith('workspace-device:global:device:')) {
        upsertGlobalRemoteDeviceIndexes(next);
      } else {
        upsertScopedRemoteDeviceIndexes(next);
      }
      if (parsed?.ownerUserId && typeof parsed.ownerUserId === 'string') {
        ownerRecords.set(parsed.ownerUserId, {
          ownerUserId: parsed.ownerUserId,
          ownerEmail: parsed.ownerEmail,
          platform: parsed.platform,
          deviceName: deviceName || parsed.deviceName,
        });
      }
      console.log(`updated SCOPED_REMOTE_DEVICES ${entry.name}`);
      updates += 1;
    }
  }
}

if (updates === 0) {
  console.error(`No scoped remote device records found for ${deviceId}`);
  process.exit(2);
}

for (const ownerRecord of ownerRecords.values()) {
  const raw = userTunnelGet(ownerRecord.ownerUserId);
  if (!raw) {
    console.warn(`missing USER_TUNNELS record for ${ownerRecord.ownerUserId}`);
    continue;
  }
  const parsed = JSON.parse(raw);
  const devices = Array.isArray(parsed.devices) ? parsed.devices : [];
  const existingIndex = devices.findIndex(
    entry => entry && typeof entry.deviceId === 'string' && entry.deviceId.trim() === deviceId
  );
  const nextDevice = {
    ...(existingIndex >= 0 && devices[existingIndex] ? devices[existingIndex] : {}),
    deviceId,
    ...(ownerRecord.deviceName ? { deviceName: ownerRecord.deviceName } : {}),
    ...(ownerRecord.platform ? { platform: ownerRecord.platform } : {}),
    enabled: true,
    ...(existingIndex >= 0 && devices[existingIndex]?.registeredAt
      ? { registeredAt: devices[existingIndex].registeredAt }
      : { registeredAt: nowIso }),
    lastSeen: nowIso,
    lastUpdated: nowIso,
  };
  if (existingIndex >= 0) {
    devices[existingIndex] = nextDevice;
  } else {
    devices.push(nextDevice);
  }
  const nextRecord = {
    ...parsed,
    devices,
  };
  userTunnelPut(ownerRecord.ownerUserId, JSON.stringify(nextRecord));
  console.log(`updated USER_TUNNELS ${ownerRecord.ownerUserId} device ${deviceId}`);
}

console.log(`Managed device tunnel sync complete for ${deviceId} (${updates} record(s)).`);
logTiming('complete', startedAt, `updates=${updates} fast=${fast}`);
