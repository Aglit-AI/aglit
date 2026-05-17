#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PACKAGE_DIR = path.resolve(__dirname, '..');
const WRITE = process.argv.includes('--write');
const NOW_ISO = new Date().toISOString();

const GLOBAL_REMOTE_DEVICE_KEY_PREFIX = 'workspace-device:global:device:';
const SCOPED_REMOTE_DEVICE_KEY_PREFIX = 'workspace-device:scope:';
const SCOPED_REMOTE_DEVICE_BY_DEVICE_INDEX_PREFIX = 'workspace-device:index:device:';
const SCOPED_REMOTE_DEVICE_SCOPE_INDEX_PREFIX = 'workspace-device:index:scope:';
const GLOBAL_REMOTE_DEVICE_LIST_INDEX_KEY = 'workspace-device:index:global:devices';

const runWrangler = args =>
  execFileSync(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ['exec', 'wrangler', ...args], {
    cwd: PACKAGE_DIR,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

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

const kvGet = key => {
  try {
    const output = runWrangler([
      'kv',
      'key',
      'get',
      '--binding',
      'SCOPED_REMOTE_DEVICES',
      '--remote',
      key,
    ]);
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

const kvPut = (key, value) => {
  if (!WRITE) {
    console.log(`[dry-run] put SCOPED_REMOTE_DEVICES ${key}`);
    return;
  }
  runWrangler(['kv', 'key', 'put', '--binding', 'SCOPED_REMOTE_DEVICES', '--remote', key, value]);
  console.log(`put SCOPED_REMOTE_DEVICES ${key}`);
};

const scopedRemoteDeviceByDeviceIndexKey = deviceId =>
  `${SCOPED_REMOTE_DEVICE_BY_DEVICE_INDEX_PREFIX}${encodeURIComponent(deviceId)}`;

const scopedRemoteDeviceScopeIndexKey = (scopeType, scopeId) =>
  `${SCOPED_REMOTE_DEVICE_SCOPE_INDEX_PREFIX}${scopeType}:${encodeURIComponent(scopeId)}:devices`;

const parseScopedRemoteDeviceKey = keyName => {
  const match = /^workspace-device:scope:(company|organization|team):([^:]+):device:(.+)$/.exec(
    keyName
  );
  if (!match) {
    return null;
  }
  return {
    scopeType: match[1],
    scopeId: match[2],
    deviceId: decodeURIComponent(match[3]),
  };
};

const parseRemoteDeviceJson = (raw, keyName) => {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    const deviceId =
      typeof parsed.deviceId === 'string' && parsed.deviceId.trim()
        ? parsed.deviceId.trim()
        : keyName.startsWith(GLOBAL_REMOTE_DEVICE_KEY_PREFIX)
          ? decodeURIComponent(keyName.slice(GLOBAL_REMOTE_DEVICE_KEY_PREFIX.length))
          : parseScopedRemoteDeviceKey(keyName)?.deviceId;
    const deviceName = typeof parsed.deviceName === 'string' ? parsed.deviceName.trim() : '';
    if (!deviceId || !deviceName) {
      return null;
    }
    const scopeMetadata = parseScopedRemoteDeviceKey(keyName);
    return {
      ...parsed,
      deviceId,
      deviceName,
      ...(scopeMetadata
        ? {
            scopeType: parsed.scopeType ?? scopeMetadata.scopeType,
            scopeId: parsed.scopeId ?? scopeMetadata.scopeId,
          }
        : {}),
    };
  } catch {
    return null;
  }
};

const pushUnique = (items, item, isSame) => {
  const index = items.findIndex(existing => isSame(existing, item));
  if (index >= 0) {
    items[index] = item;
  } else {
    items.push(item);
  }
};

const main = () => {
  const byDevice = new Map();
  const byScope = new Map();
  const globalDevices = [];
  let scopedRecordCount = 0;
  let globalRecordCount = 0;
  let skippedRecordCount = 0;

  const scopedKeys = [
    ...kvList(`${SCOPED_REMOTE_DEVICE_KEY_PREFIX}company:`),
    ...kvList(`${SCOPED_REMOTE_DEVICE_KEY_PREFIX}organization:`),
    ...kvList(`${SCOPED_REMOTE_DEVICE_KEY_PREFIX}team:`),
  ];

  for (const entry of scopedKeys) {
    const keyName = typeof entry?.name === 'string' ? entry.name : '';
    const keyMetadata = parseScopedRemoteDeviceKey(keyName);
    if (!keyMetadata) {
      continue;
    }
    const record = parseRemoteDeviceJson(kvGet(keyName), keyName);
    if (!record || !record.scopeType || !record.scopeId) {
      skippedRecordCount += 1;
      continue;
    }
    scopedRecordCount += 1;
    const deviceIndex = byDevice.get(record.deviceId) ?? { scopedDevices: [] };
    pushUnique(
      deviceIndex.scopedDevices,
      record,
      existing =>
        existing.deviceId === record.deviceId &&
        existing.scopeType === record.scopeType &&
        existing.scopeId === record.scopeId
    );
    byDevice.set(record.deviceId, deviceIndex);

    const scopeIndexKey = `${record.scopeType}:${record.scopeId}`;
    const scopeDevices = byScope.get(scopeIndexKey) ?? {
      scopeType: record.scopeType,
      scopeId: record.scopeId,
      devices: [],
    };
    pushUnique(scopeDevices.devices, record, existing => existing.deviceId === record.deviceId);
    byScope.set(scopeIndexKey, scopeDevices);
  }

  for (const entry of kvList(GLOBAL_REMOTE_DEVICE_KEY_PREFIX)) {
    const keyName = typeof entry?.name === 'string' ? entry.name : '';
    if (!keyName || keyName.startsWith(SCOPED_REMOTE_DEVICE_BY_DEVICE_INDEX_PREFIX)) {
      continue;
    }
    const record = parseRemoteDeviceJson(kvGet(keyName), keyName);
    if (!record) {
      skippedRecordCount += 1;
      continue;
    }
    globalRecordCount += 1;
    pushUnique(globalDevices, record, existing => existing.deviceId === record.deviceId);
    const deviceIndex = byDevice.get(record.deviceId) ?? { scopedDevices: [] };
    deviceIndex.globalDevice = record;
    byDevice.set(record.deviceId, deviceIndex);
  }

  for (const [deviceId, index] of byDevice.entries()) {
    kvPut(
      scopedRemoteDeviceByDeviceIndexKey(deviceId),
      JSON.stringify({
        version: 1,
        deviceId,
        scopedDevices: index.scopedDevices ?? [],
        ...(index.globalDevice ? { globalDevice: index.globalDevice } : {}),
        updatedAt: NOW_ISO,
      })
    );
  }

  for (const scopeIndex of byScope.values()) {
    kvPut(
      scopedRemoteDeviceScopeIndexKey(scopeIndex.scopeType, scopeIndex.scopeId),
      JSON.stringify({ version: 1, ...scopeIndex, updatedAt: NOW_ISO })
    );
  }

  kvPut(
    GLOBAL_REMOTE_DEVICE_LIST_INDEX_KEY,
    JSON.stringify({ version: 1, devices: globalDevices, updatedAt: NOW_ISO })
  );

  console.log(
    `${WRITE ? 'Backfilled' : 'Dry run'} ${byDevice.size} device index(es), ${
      byScope.size
    } scope index(es), and 1 global index from ${scopedRecordCount} scoped + ${globalRecordCount} global record(s). Skipped ${skippedRecordCount}.`
  );
  if (!WRITE) {
    console.log('Re-run with --write to apply the KV migration.');
  }
};

main();
