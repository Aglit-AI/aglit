#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PACKAGE_DIR = path.resolve(__dirname, '..');
const REGISTRY_PATH = path.resolve(PACKAGE_DIR, '../pipeline-app/data/managed-device-registry.json');
const GENERATED_WORKSPACES_PATH = path.resolve(
  PACKAGE_DIR,
  '../pipeline-app/data/generated-enterprise-workspaces.json'
);
const WRANGLER_CWD = PACKAGE_DIR;
const NOW_ISO = new Date().toISOString();
const DRY_RUN = process.argv.includes('--dry-run');
const DEVICE_ID_FILTER = (() => {
  const index = process.argv.indexOf('--device-id');
  if (index === -1) {
    return '';
  }
  return normalizeArgValue(process.argv[index + 1]);
})();
const WORKSPACE_SUBDOMAIN_FILTER = (() => {
  const index = process.argv.indexOf('--workspace-subdomain');
  if (index === -1) {
    return '';
  }
  const normalized = normalizeArgValue(process.argv[index + 1]).toLowerCase();
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(normalized) ? normalized : '';
})();
const SHOULD_PROBE_HEALTH = process.argv.includes('--probe-health') || Boolean(DEVICE_ID_FILTER);
const HEALTH_PROBE_TIMEOUT_MS = 8000;

function normalizeArgValue(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : '';
}

const REMOTE_ACCESS_SCOPE_TYPES = new Set(['company', 'organization', 'team']);

function applyRegistryRuntimeTarget(record, entry) {
  if (!record || typeof record !== 'object') {
    return record;
  }
  if (entry?.runtimeTarget === 'host') {
    record.runtimeTarget = 'host';
  } else {
    delete record.runtimeTarget;
  }
  return record;
}

const shellQuote = value => `'${String(value).replace(/'/g, `'\\''`)}'`;
const kvGetCache = new Map();
const kvListCache = new Map();
const WRANGLER_MAX_ATTEMPTS = 4;
const VOLATILE_KV_COMPARE_KEYS = new Set([
  'lastHeartbeat',
  'lastUpdated',
  'lastVerified',
  'registeredAt',
  'tunnelStartedAt',
  'updatedAt',
]);

const waitForRetry = attempt => {
  const delayMs = attempt * 1000;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
};

const isRetryableWranglerError = error => {
  const message = String(error?.message || '');
  const stderr = String(error?.stderr || '');
  const stdout = String(error?.stdout || '');
  return (
    Boolean(error && typeof error === 'object' && error.signal === 'SIGKILL') ||
    message.includes('SIGKILL') ||
    message.includes('fetch failed') ||
    stderr.includes('fetch failed') ||
    stdout.includes('fetch failed') ||
    stderr.includes('Authentication error [code: 10000]') ||
    stdout.includes('Authentication error [code: 10000]') ||
    stderr.includes('401: Unauthorized') ||
    stdout.includes('401: Unauthorized') ||
    stderr.includes('connect ETIMEDOUT') ||
    stderr.includes('ECONNRESET') ||
    stderr.includes('EAI_AGAIN')
  );
};

const runWrangler = args => {
  let lastError = null;
  for (let attempt = 1; attempt <= WRANGLER_MAX_ATTEMPTS; attempt += 1) {
    try {
      if (process.platform === 'win32') {
        return execFileSync('pnpm.cmd', ['exec', 'wrangler', ...args], {
          cwd: WRANGLER_CWD,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }).trim();
      }

      const commandLine = ['pnpm', 'exec', 'wrangler', ...args].map(shellQuote).join(' ');
      return execFileSync('/bin/zsh', ['-lc', commandLine], {
        cwd: WRANGLER_CWD,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    } catch (error) {
      lastError = error;
      if (!isRetryableWranglerError(error) || attempt === WRANGLER_MAX_ATTEMPTS) {
        throw error;
      }
      console.warn(
        `[wrangler] retrying after transient failure (${attempt}/${WRANGLER_MAX_ATTEMPTS})`
      );
      waitForRetry(attempt);
    }
  }
  throw lastError;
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

const kvList = (binding, prefix) => {
  const cacheKey = `${binding}:${prefix || ''}`;
  if (kvListCache.has(cacheKey)) {
    return kvListCache.get(cacheKey);
  }
  const result =
    parseJsonOutput(
      runWrangler([
        'kv',
        'key',
        'list',
        '--binding',
        binding,
        '--remote',
        ...(prefix ? ['--prefix', prefix] : []),
      ])
    ) ?? [];
  kvListCache.set(cacheKey, result);
  return result;
};

const kvGet = (binding, key) => {
  const cacheKey = `${binding}:${key}`;
  if (kvGetCache.has(cacheKey)) {
    return kvGetCache.get(cacheKey);
  }
  let output = '';
  try {
    output = runWrangler(['kv', 'key', 'get', '--binding', binding, '--remote', key]);
  } catch (error) {
    const stderr = String(error?.stderr || '');
    const stdout = String(error?.stdout || '');
    if (stderr.includes('404: Not Found') || stdout.includes('404: Not Found')) {
      kvGetCache.set(cacheKey, null);
      return null;
    }
    throw error;
  }
  const result = output ? output : null;
  kvGetCache.set(cacheKey, result);
  return result;
};

const normalizeForKvCompare = value => {
  if (Array.isArray(value)) {
    return value
      .map(normalizeForKvCompare)
      .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !VOLATILE_KV_COMPARE_KEYS.has(key))
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nestedValue]) => [key, normalizeForKvCompare(nestedValue)])
  );
};

const toComparableKvValue = value => {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) {
    return '';
  }
  try {
    return JSON.stringify(normalizeForKvCompare(JSON.parse(trimmed)));
  } catch {
    return trimmed;
  }
};

const kvValuesMatch = (currentValue, nextValue) =>
  currentValue !== null && toComparableKvValue(currentValue) === toComparableKvValue(nextValue);

const kvPut = (binding, key, value) => {
  if (DRY_RUN) {
    console.log(`[dry-run] put ${binding} ${key}`);
    return;
  }
  const currentValue = kvGet(binding, key);
  if (kvValuesMatch(currentValue, value)) {
    kvGetCache.set(`${binding}:${key}`, currentValue);
    return;
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-kv-put-'));
  const payloadPath = path.join(tmpDir, 'payload.json');
  try {
    fs.writeFileSync(payloadPath, value, 'utf8');
    runWrangler(['kv', 'key', 'put', '--binding', binding, '--remote', key, '--path', payloadPath]);
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Best effort temp cleanup.
    }
  }
  kvGetCache.set(`${binding}:${key}`, value);
  for (const cacheKey of kvListCache.keys()) {
    if (cacheKey.startsWith(`${binding}:`)) {
      kvListCache.delete(cacheKey);
    }
  }
  console.log(`put ${binding} ${key}`);
};

const kvDelete = (binding, key) => {
  if (DRY_RUN) {
    console.log(`[dry-run] delete ${binding} ${key}`);
    return;
  }
  runWrangler(['kv', 'key', 'delete', '--binding', binding, '--remote', key]);
  kvGetCache.delete(`${binding}:${key}`);
  for (const cacheKey of kvListCache.keys()) {
    if (cacheKey.startsWith(`${binding}:`)) {
      kvListCache.delete(cacheKey);
    }
  }
  console.log(`delete ${binding} ${key}`);
};

const globalRemoteDeviceKey = deviceId => `workspace-device:global:device:${deviceId}`;
const SCOPED_REMOTE_DEVICE_BY_DEVICE_INDEX_PREFIX = 'workspace-device:index:device:';
const SCOPED_REMOTE_DEVICE_SCOPE_INDEX_PREFIX = 'workspace-device:index:scope:';
const GLOBAL_REMOTE_DEVICE_LIST_INDEX_KEY = 'workspace-device:index:global:devices';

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
    deviceId: match[3],
  };
};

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

const readDeviceIndex = deviceId => {
  const raw = kvGet('SCOPED_REMOTE_DEVICES', scopedRemoteDeviceByDeviceIndexKey(deviceId));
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

  const deviceIndex = readDeviceIndex(record.deviceId);
  const scopedDevices = Array.isArray(deviceIndex.scopedDevices) ? deviceIndex.scopedDevices : [];
  const nextScopedDevices = scopedDevices.filter(
    device =>
      !(
        device?.deviceId === record.deviceId &&
        device?.scopeType === record.scopeType &&
        device?.scopeId === record.scopeId
      )
  );
  nextScopedDevices.push(record);
  kvPut(
    'SCOPED_REMOTE_DEVICES',
    scopedRemoteDeviceByDeviceIndexKey(record.deviceId),
    JSON.stringify({
      version: 1,
      deviceId: record.deviceId,
      scopedDevices: nextScopedDevices,
      ...(isRemoteDeviceRecord(deviceIndex.globalDevice)
        ? { globalDevice: deviceIndex.globalDevice }
        : {}),
      updatedAt: NOW_ISO,
    })
  );

  const scopeIndexKey = scopedRemoteDeviceScopeIndexKey(record.scopeType, record.scopeId);
  const scopeDevices = parseRemoteDeviceList(kvGet('SCOPED_REMOTE_DEVICES', scopeIndexKey));
  const nextScopeDevices = scopeDevices.filter(device => device.deviceId !== record.deviceId);
  nextScopeDevices.push(record);
  kvPut(
    'SCOPED_REMOTE_DEVICES',
    scopeIndexKey,
    JSON.stringify({
      version: 1,
      scopeType: record.scopeType,
      scopeId: record.scopeId,
      devices: nextScopeDevices,
      updatedAt: NOW_ISO,
    })
  );
};

const upsertGlobalRemoteDeviceIndexes = record => {
  if (!isRemoteDeviceRecord(record)) {
    return;
  }

  const deviceIndex = readDeviceIndex(record.deviceId);
  kvPut(
    'SCOPED_REMOTE_DEVICES',
    scopedRemoteDeviceByDeviceIndexKey(record.deviceId),
    JSON.stringify({
      version: 1,
      deviceId: record.deviceId,
      scopedDevices: Array.isArray(deviceIndex.scopedDevices) ? deviceIndex.scopedDevices : [],
      globalDevice: record,
      updatedAt: NOW_ISO,
    })
  );

  // Exact-device rollout updates direct/per-device and company indexes only.
  // The shared global discovery inventory belongs to a full registry sync.
  if (DEVICE_ID_FILTER) return;

  const globalDevices = parseRemoteDeviceList(
    kvGet('SCOPED_REMOTE_DEVICES', GLOBAL_REMOTE_DEVICE_LIST_INDEX_KEY)
  );
  const nextGlobalDevices = globalDevices.filter(device => device.deviceId !== record.deviceId);
  nextGlobalDevices.push(record);
  kvPut(
    'SCOPED_REMOTE_DEVICES',
    GLOBAL_REMOTE_DEVICE_LIST_INDEX_KEY,
    JSON.stringify({ version: 1, devices: nextGlobalDevices, updatedAt: NOW_ISO })
  );
};

const deleteScopedRemoteDeviceIndexes = (scopeType, scopeId, deviceId) => {
  const deviceIndexKey = scopedRemoteDeviceByDeviceIndexKey(deviceId);
  const rawDeviceIndex = kvGet('SCOPED_REMOTE_DEVICES', deviceIndexKey);
  if (rawDeviceIndex) {
    try {
      const deviceIndex = JSON.parse(rawDeviceIndex);
      kvPut(
        'SCOPED_REMOTE_DEVICES',
        deviceIndexKey,
        JSON.stringify({
          version: 1,
          deviceId,
          scopedDevices: (Array.isArray(deviceIndex.scopedDevices)
            ? deviceIndex.scopedDevices
            : []
          ).filter(
            device =>
              !(
                device?.deviceId === deviceId &&
                device?.scopeType === scopeType &&
                device?.scopeId === scopeId
              )
          ),
          ...(isRemoteDeviceRecord(deviceIndex.globalDevice)
            ? { globalDevice: deviceIndex.globalDevice }
            : {}),
          updatedAt: NOW_ISO,
        })
      );
    } catch {
      // Index cleanup is best-effort; direct records remain authoritative.
    }
  }

  const scopeIndexKey = scopedRemoteDeviceScopeIndexKey(scopeType, scopeId);
  const scopeDevices = parseRemoteDeviceList(kvGet('SCOPED_REMOTE_DEVICES', scopeIndexKey));
  if (scopeDevices.length > 0) {
    kvPut(
      'SCOPED_REMOTE_DEVICES',
      scopeIndexKey,
      JSON.stringify({
        version: 1,
        scopeType,
        scopeId,
        devices: scopeDevices.filter(device => device.deviceId !== deviceId),
        updatedAt: NOW_ISO,
      })
    );
  }
};

const readRegistry = () => {
  const raw = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8'));
  if (!Array.isArray(raw)) {
    throw new Error(`Managed device registry is not an array: ${REGISTRY_PATH}`);
  }
  return validateRegistryInvariants(raw);
};

const readGeneratedWorkspaces = () => {
  const raw = JSON.parse(fs.readFileSync(GENERATED_WORKSPACES_PATH, 'utf8'));
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.workspaces)) {
    throw new Error(`Invalid generated workspaces file: ${GENERATED_WORKSPACES_PATH}`);
  }
  return raw.workspaces.filter(entry => entry && typeof entry === 'object');
};

const flattenRegistryDevices = registry =>
  registry.flatMap(entry => {
    if (!entry || typeof entry !== 'object') {
      return [];
    }
    return [entry];
  });

const normalizeOptionalString = value =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : '';

const REQUIRED_FLEET_ACCESS_EMAIL = 'allen@aglit.ai';
const normalizeRegistryIdentity = value => normalizeOptionalString(value).toLocaleLowerCase();

const validateRegistryInvariants = registry => {
  const deviceNames = new Map();
  const agentNames = new Map();

  for (const device of registry) {
    const deviceName = normalizeOptionalString(device?.deviceName);
    const deviceNameKey = normalizeRegistryIdentity(deviceName);
    const existingDeviceName = deviceNames.get(deviceNameKey);
    if (!deviceName || existingDeviceName) {
      throw new Error(
        existingDeviceName
          ? `Managed device registry device names must be unique: "${deviceName}" conflicts with "${existingDeviceName}".`
          : 'Managed device registry entries must have a deviceName.'
      );
    }
    deviceNames.set(deviceNameKey, deviceName);

    const workspaces = Array.isArray(device.workspaces) ? device.workspaces : [];
    if (workspaces.length !== 1) {
      throw new Error(
        `Managed employee "${deviceName}" must have exactly one workspace; found ${workspaces.length}. Register each additional workspace under a uniquely named employee.`
      );
    }

    const deviceAllowedEmails = new Set(
      normalizeAllowedEmailPatterns(device.remoteAccessAllowedEmailPatterns)
    );
    if (!deviceAllowedEmails.has(REQUIRED_FLEET_ACCESS_EMAIL)) {
      throw new Error(
        `Managed employee "${deviceName}" must allow ${REQUIRED_FLEET_ACCESS_EMAIL} at the device level.`
      );
    }

    const workspaceAllowedEmails = new Set(
      normalizeAllowedEmailPatterns(workspaces[0]?.remoteAccessAllowedEmailPatterns)
    );
    if (!workspaceAllowedEmails.has(REQUIRED_FLEET_ACCESS_EMAIL)) {
      throw new Error(
        `Managed employee "${deviceName}" must allow ${REQUIRED_FLEET_ACCESS_EMAIL} for its workspace.`
      );
    }

    const agentName = normalizeOptionalString(workspaces[0]?.primaryAssistantName) || deviceName;
    const agentNameKey = normalizeRegistryIdentity(agentName);
    const existingAgentName = agentNames.get(agentNameKey);
    if (existingAgentName) {
      throw new Error(
        `Managed registry agent names must be unique: "${agentName}" conflicts with "${existingAgentName}".`
      );
    }
    agentNames.set(agentNameKey, agentName);
  }

  return registry;
};

const normalizeSubdomainToken = value => {
  const normalized = normalizeOptionalString(value).toLowerCase();
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(normalized) ? normalized : '';
};

const normalizeManagedWorkspaceEntry = entry => {
  if (!entry || typeof entry !== 'object') {
    return null;
  }
  const record = entry;
  const slug = normalizeOptionalString(record.slug);
  if (!slug) {
    return null;
  }
  const workspaceId = normalizeOptionalString(record.workspaceId);
  const notes = normalizeOptionalString(record.notes);
  const companyId = normalizeOptionalString(record.companyId);
  const companyName = normalizeOptionalString(record.companyName);
  const companyLogoUrl = normalizeOptionalString(record.companyLogoUrl);
  const primaryAssistantAgentId = normalizeOptionalString(record.primaryAssistantAgentId);
  const primaryAssistantName = normalizeOptionalString(record.primaryAssistantName);
  const primaryAssistantShortDescription = normalizeOptionalString(
    record.primaryAssistantShortDescription
  );
  const primaryAssistantExamplePhrases = Array.isArray(record.primaryAssistantExamplePhrases)
    ? record.primaryAssistantExamplePhrases
        .map(value => normalizeOptionalString(value))
        .filter(Boolean)
    : [];
  const workspaceAllowedEmailPatterns = Array.isArray(record.remoteAccessAllowedEmailPatterns)
    ? record.remoteAccessAllowedEmailPatterns
        .map(value => normalizeOptionalString(value).toLowerCase())
        .filter(Boolean)
    : [];
  const workspaceAllowedEmailPatternsOverride = Array.isArray(
    record.remoteAccessAllowedEmailPatternsOverride
  )
    ? record.remoteAccessAllowedEmailPatternsOverride
        .map(value => normalizeOptionalString(value).toLowerCase())
        .filter(Boolean)
    : [];
  const remoteAccessAllowedEmailPatterns = Array.from(
    new Set([...workspaceAllowedEmailPatterns, ...workspaceAllowedEmailPatternsOverride])
  );
  return {
    slug,
    ...(notes ? { notes } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(companyId ? { companyId } : {}),
    ...(companyName ? { companyName } : {}),
    ...(companyLogoUrl ? { companyLogoUrl } : {}),
    ...(primaryAssistantAgentId ? { primaryAssistantAgentId } : {}),
    ...(primaryAssistantName ? { primaryAssistantName } : {}),
    ...(primaryAssistantShortDescription ? { primaryAssistantShortDescription } : {}),
    ...(primaryAssistantExamplePhrases.length > 0 ? { primaryAssistantExamplePhrases } : {}),
    remoteAccessAllowedEmailPatterns,
  };
};

const normalizeManagedWorkspaces = value =>
  Array.isArray(value) ? value.map(normalizeManagedWorkspaceEntry).filter(Boolean) : [];

const normalizeAllowedEmailPatterns = value =>
  Array.isArray(value)
    ? value.map(entry => normalizeOptionalString(entry).toLowerCase()).filter(Boolean)
    : [];

const normalizeRemoteAccessEntry = (entry, fallback) => {
  if (!entry || typeof entry !== 'object') {
    return null;
  }
  const record = entry;
  const scopeType = normalizeOptionalString(record.scopeType);
  if (!REMOTE_ACCESS_SCOPE_TYPES.has(scopeType)) {
    return null;
  }
  const scopeId = normalizeOptionalString(record.scopeId);
  const companyId = normalizeOptionalString(record.companyId) || scopeId;
  const ownerUserId = normalizeOptionalString(record.ownerUserId);
  const ownerEmail = normalizeOptionalString(record.ownerEmail).toLowerCase();
  const deviceId = normalizeOptionalString(fallback.deviceId);
  const deviceName = normalizeOptionalString(fallback.deviceName);
  if (!scopeId || !companyId || !ownerUserId || !ownerEmail || !deviceId || !deviceName) {
    return null;
  }
  return {
    deviceId,
    deviceName,
    platform: fallback.platform,
    ...(fallback.runtimeTarget === 'host' ? { runtimeTarget: 'host' } : {}),
    scopeType,
    scopeId,
    companyId,
    organizationId:
      scopeType === 'organization' || scopeType === 'team'
        ? normalizeOptionalString(record.organizationId)
        : '',
    teamId: scopeType === 'team' ? normalizeOptionalString(record.teamId) : '',
    ownerUserId,
    ownerEmail,
    registeredByUserId: normalizeOptionalString(record.registeredByUserId) || ownerUserId,
    registeredByEmail:
      normalizeOptionalString(record.registeredByEmail).toLowerCase() || ownerEmail,
    registeredByRole: normalizeOptionalString(record.registeredByRole) || 'aglit_employee',
    remoteAccessAllowedEmailPatterns: normalizeAllowedEmailPatterns(
      fallback.remoteAccessAllowedEmailPatterns
    ),
    managedWorkspaces: normalizeManagedWorkspaces(fallback.managedWorkspaces),
  };
};

const dedupeRemoteAccessEntries = entries => {
  const seen = new Set();
  const results = [];
  for (const entry of entries) {
    if (!entry) {
      continue;
    }
    const key = [
      normalizeOptionalString(entry.deviceId),
      normalizeOptionalString(entry.scopeType),
      normalizeOptionalString(entry.scopeId),
      normalizeOptionalString(entry.ownerUserId),
    ].join('::');
    if (!key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    results.push(entry);
  }
  return results;
};

const expandManagedWorkspaceCompanyScopes = entry => {
  if (!entry || entry.scopeType !== 'company') {
    return entry ? [entry] : [];
  }

  const results = [entry];
  const managedWorkspaces = Array.isArray(entry.managedWorkspaces) ? entry.managedWorkspaces : [];
  for (const workspace of managedWorkspaces) {
    const companyId = normalizeOptionalString(workspace?.companyId).toLowerCase();
    if (!companyId || companyId === entry.scopeId) {
      continue;
    }
    results.push({
      ...entry,
      scopeType: 'company',
      scopeId: companyId,
      companyId,
    });
  }
  return dedupeRemoteAccessEntries(results);
};

const collectRegistryRemoteAccessEntries = registry => {
  const results = [];
  for (const deviceRecord of flattenRegistryDevices(registry)) {
    const devicePlatform = normalizeOptionalString(deviceRecord.platform);
    const deviceRemoteAccess = normalizeRemoteAccessEntry(deviceRecord.remoteAccess, {
      deviceId: deviceRecord.deviceId,
      deviceName: deviceRecord.deviceName,
      platform: devicePlatform,
      runtimeTarget: normalizeOptionalString(deviceRecord.runtimeTarget),
      remoteAccessAllowedEmailPatterns: deviceRecord.remoteAccessAllowedEmailPatterns,
      managedWorkspaces: deviceRecord.workspaces,
    });
    if (deviceRemoteAccess) {
      results.push(...expandManagedWorkspaceCompanyScopes(deviceRemoteAccess));
    }
  }
  return dedupeRemoteAccessEntries(results);
};

const collectWorkspaceSubdomainRegistrations = workspaces => {
  const results = new Map();
  for (const workspace of workspaces) {
    const workspaceId = normalizeOptionalString(workspace.workspaceId);
    if (!workspaceId) {
      continue;
    }
    const companyId = normalizeOptionalString(workspace.companyId).toLowerCase();
    const companyName = normalizeOptionalString(workspace.companyName);
    const vanitySubdomains = Array.isArray(workspace.vanitySubdomains)
      ? workspace.vanitySubdomains
      : [];
    for (const vanitySubdomain of vanitySubdomains) {
      const token = normalizeSubdomainToken(vanitySubdomain);
      if (!token || results.has(token)) {
        continue;
      }
      results.set(token, {
        subdomainHash: token,
        publicKey: 'managed-workspace-vanity',
        publicKeyFingerprint: `workspace:${token}`,
        allowedAgents: [],
        registeredAt: NOW_ISO,
        lastVerified: NOW_ISO,
        accessCount: 0,
        status: 'active',
        verificationMethod: 'rsa-sha256',
        routeKind: 'workspace-vanity',
        managedByRegistry: true,
        vanitySubdomain: token,
        workspaceId,
        ...(companyId ? { companyId } : {}),
        ...(companyName ? { companyName } : {}),
        lastUpdated: NOW_ISO,
        mcpServerInfo: {
          localPort: 0,
          tunnelStartedAt: NOW_ISO,
          lastHeartbeat: NOW_ISO,
          tunnelStatus: 'active',
        },
      });
    }
  }
  return results;
};

const findSourceDevice = (tunnelRecord, entry) => {
  const devices = Array.isArray(tunnelRecord.devices) ? tunnelRecord.devices : [];
  const byId = candidateId =>
    devices.find(device => normalizeOptionalString(device?.deviceId) === candidateId) ?? null;
  return byId(entry.deviceId) || null;
};

const buildUpdatedTunnelRecord = (existing, entry, options = {}) => {
  if (!existing || typeof existing !== 'object') {
    throw new Error(`Missing USER_TUNNELS record for ${entry.ownerUserId}`);
  }

  const devices = Array.isArray(existing.devices) ? [...existing.devices] : [];
  const sourceDevice = findSourceDevice(existing, entry);
  const globalManagedDeviceRaw = kvGet(
    'SCOPED_REMOTE_DEVICES',
    globalRemoteDeviceKey(entry.deviceId)
  );
  const globalManagedDevice = globalManagedDeviceRaw ? JSON.parse(globalManagedDeviceRaw) : null;
  const healthySeenAt =
    options.probedHealthyAt ||
    normalizeOptionalString(globalManagedDevice?.lastSeen) ||
    normalizeOptionalString(globalManagedDevice?.lastUpdated) ||
    '';

  const updatedDevice = {
    ...(sourceDevice && typeof sourceDevice === 'object' ? sourceDevice : {}),
    deviceId: entry.deviceId,
    deviceName: entry.deviceName,
    enabled: true,
    registeredAt:
      normalizeOptionalString(sourceDevice?.registeredAt) ||
      normalizeOptionalString(existing.registeredAt) ||
      NOW_ISO,
    lastUpdated: NOW_ISO,
    lastSeen:
      healthySeenAt ||
      normalizeOptionalString(sourceDevice?.lastSeen) ||
      normalizeOptionalString(sourceDevice?.lastUpdated) ||
      normalizeOptionalString(existing.lastSeen) ||
      NOW_ISO,
    ...(entry.platform ? { platform: entry.platform } : {}),
    ...(entry.remoteAccessAllowedEmailPatterns.length > 0
      ? { remoteAccessAllowedEmailPatterns: entry.remoteAccessAllowedEmailPatterns }
      : {}),
    ...(entry.managedWorkspaces.length > 0 ? { managedWorkspaces: entry.managedWorkspaces } : {}),
  };
  applyRegistryRuntimeTarget(updatedDevice, entry);

  const nextDevices = devices.filter(device => {
    const deviceId = normalizeOptionalString(device?.deviceId);
    return deviceId !== entry.deviceId;
  });
  nextDevices.push(updatedDevice);

  return {
    ...existing,
    userId: normalizeOptionalString(existing.userId) || entry.ownerUserId,
    devices: nextDevices,
  };
};

const buildUpdatedGlobalManagedDeviceRecord = (existing, entry, options = {}) => {
  const existingRecord = existing && typeof existing === 'object' ? existing : {};
  const {
    scopeType: _scopeType,
    scopeId: _scopeId,
    companyId: _companyId,
    organizationId: _organizationId,
    teamId: _teamId,
    ...record
  } = existingRecord;
  const healthySeenAt = options.probedHealthyAt || '';
  const updated = {
    ...record,
    deviceId: entry.deviceId,
    deviceName: entry.deviceName,
    ...(entry.platform ? { platform: entry.platform } : {}),
    enabled: true,
    managedByRegistry: true,
    ownerUserId: entry.ownerUserId,
    ownerEmail: entry.ownerEmail,
    registeredByUserId: entry.registeredByUserId,
    registeredByEmail: entry.registeredByEmail,
    registeredByRole: entry.registeredByRole,
    ...(entry.remoteAccessAllowedEmailPatterns.length > 0
      ? { remoteAccessAllowedEmailPatterns: entry.remoteAccessAllowedEmailPatterns }
      : {}),
    ...(entry.managedWorkspaces.length > 0 ? { managedWorkspaces: entry.managedWorkspaces } : {}),
    lastUpdated: healthySeenAt || NOW_ISO,
    lastSeen:
      healthySeenAt ||
      normalizeOptionalString(record.lastSeen) ||
      normalizeOptionalString(record.lastUpdated) ||
      NOW_ISO,
  };
  return applyRegistryRuntimeTarget(updated, entry);
};

const scopedRemoteDeviceKey = entry =>
  `workspace-device:scope:${entry.scopeType}:${entry.scopeId}:device:${entry.deviceId}`;

const scopedRemoteDevicePrefix = entry =>
  `workspace-device:scope:${entry.scopeType}:${entry.scopeId}:`;

const probeManagedDeviceHealth = async entry => {
  if (!SHOULD_PROBE_HEALTH) {
    return '';
  }
  const deviceId = normalizeOptionalString(entry.deviceId).toLowerCase();
  if (!deviceId || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(deviceId)) {
    return '';
  }
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), HEALTH_PROBE_TIMEOUT_MS);
  try {
    const response = await fetch(`https://${deviceId}-api.aglit.ai/remote-access/api/health`, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
      },
    });
    if (!response.ok) {
      console.warn(
        `[sync-managed-device-registry] health probe failed for ${entry.deviceId}: ${response.status}`
      );
      return '';
    }
    const payload = await response.json().catch(() => null);
    if (payload && typeof payload === 'object' && payload.status === 'ok') {
      return NOW_ISO;
    }
    console.warn(
      `[sync-managed-device-registry] health probe returned non-ok payload for ${entry.deviceId}`
    );
    return '';
  } catch (error) {
    console.warn(
      `[sync-managed-device-registry] health probe failed for ${entry.deviceId}: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    return '';
  } finally {
    clearTimeout(timeoutId);
  }
};

const buildScopedRemoteDeviceRecord = (entry, tunnelRecord) => {
  const device =
    (Array.isArray(tunnelRecord.devices)
      ? tunnelRecord.devices.find(
          candidate => normalizeOptionalString(candidate?.deviceId) === entry.deviceId
        )
      : null) || null;
  if (!device) {
    throw new Error(
      `Updated tunnel record for ${entry.ownerUserId} does not include device ${entry.deviceId}`
    );
  }
  return applyRegistryRuntimeTarget(
    {
      deviceId: entry.deviceId,
      deviceName: entry.deviceName,
      ...(entry.platform ? { platform: entry.platform } : {}),
      ...(device.specs && typeof device.specs === 'object' ? { specs: device.specs } : {}),
      ...(Array.isArray(device.agentEmailBoxes) ? { agentEmailBoxes: device.agentEmailBoxes } : {}),
      ...(normalizeOptionalString(device.appVersion)
        ? { appVersion: device.appVersion.trim() }
        : {}),
      enabled: true,
      registeredAt: normalizeOptionalString(device.registeredAt) || NOW_ISO,
      lastSeen: normalizeOptionalString(device.lastSeen) || NOW_ISO,
      lastUpdated: NOW_ISO,
      scopeType: entry.scopeType,
      scopeId: entry.scopeId,
      companyId: entry.companyId,
      ...(entry.organizationId ? { organizationId: entry.organizationId } : {}),
      ...(entry.teamId ? { teamId: entry.teamId } : {}),
      ownerUserId: entry.ownerUserId,
      ownerEmail: entry.ownerEmail,
      registeredByUserId: entry.registeredByUserId,
      registeredByEmail: entry.registeredByEmail,
      registeredByRole: entry.registeredByRole,
      managedByRegistry: true,
      ...(entry.remoteAccessAllowedEmailPatterns.length > 0
        ? { remoteAccessAllowedEmailPatterns: entry.remoteAccessAllowedEmailPatterns }
        : {}),
      ...(entry.managedWorkspaces.length > 0 ? { managedWorkspaces: entry.managedWorkspaces } : {}),
    },
    entry
  );
};

const syncEntry = async entry => {
  const rawTunnelRecord = kvGet('USER_TUNNELS', entry.ownerUserId);
  const tunnelRecord = rawTunnelRecord ? JSON.parse(rawTunnelRecord) : null;
  const globalManagedDeviceRaw = kvGet(
    'SCOPED_REMOTE_DEVICES',
    globalRemoteDeviceKey(entry.deviceId)
  );
  const globalManagedDevice = globalManagedDeviceRaw ? JSON.parse(globalManagedDeviceRaw) : null;
  const probedHealthyAt = await probeManagedDeviceHealth(entry);

  const updatedTunnelRecord = buildUpdatedTunnelRecord(tunnelRecord, entry, { probedHealthyAt });
  kvPut('USER_TUNNELS', entry.ownerUserId, JSON.stringify(updatedTunnelRecord));

  const updatedGlobalManagedDevice = buildUpdatedGlobalManagedDeviceRecord(
    globalManagedDevice,
    entry,
    {
      probedHealthyAt,
    }
  );
  kvPut(
    'SCOPED_REMOTE_DEVICES',
    globalRemoteDeviceKey(entry.deviceId),
    JSON.stringify(updatedGlobalManagedDevice)
  );
  upsertGlobalRemoteDeviceIndexes(updatedGlobalManagedDevice);

  const scopedRecord = buildScopedRemoteDeviceRecord(entry, updatedTunnelRecord);
  const key = scopedRemoteDeviceKey(entry);
  kvPut('SCOPED_REMOTE_DEVICES', key, JSON.stringify(scopedRecord));
  upsertScopedRemoteDeviceIndexes(scopedRecord);
  return {
    key,
    scopePrefix: scopedRemoteDevicePrefix(entry),
  };
};

const main = async () => {
  const registry = readRegistry();
  const workspaceSubdomainRegistrations =
    collectWorkspaceSubdomainRegistrations(readGeneratedWorkspaces());
  if (WORKSPACE_SUBDOMAIN_FILTER) {
    const registration = workspaceSubdomainRegistrations.get(WORKSPACE_SUBDOMAIN_FILTER);
    if (!registration) {
      throw new Error(
        `No generated workspace vanity subdomain registration found for ${WORKSPACE_SUBDOMAIN_FILTER}`
      );
    }
    kvPut('SUBDOMAIN_REGISTRY', WORKSPACE_SUBDOMAIN_FILTER, JSON.stringify(registration));
    console.log(
      `${DRY_RUN ? 'Dry run complete' : 'Registry sync complete'} for workspace subdomain ${WORKSPACE_SUBDOMAIN_FILTER}.`
    );
    return;
  }

  if (!DEVICE_ID_FILTER) {
    for (const [subdomainHash, registration] of workspaceSubdomainRegistrations) {
      kvPut('SUBDOMAIN_REGISTRY', subdomainHash, JSON.stringify(registration));
    }
  }

  const entries = collectRegistryRemoteAccessEntries(registry).filter(entry =>
    DEVICE_ID_FILTER ? entry.deviceId === DEVICE_ID_FILTER : true
  );
  if (entries.length === 0) {
    console.log('No managed registry remote-access entries found.');
    return;
  }

  const desiredKeys = new Set();
  const desiredKeysByScopePrefix = new Map();
  for (const entry of entries) {
    const { key, scopePrefix } = await syncEntry(entry);
    desiredKeys.add(key);
    const keys = desiredKeysByScopePrefix.get(scopePrefix) ?? new Set();
    keys.add(key);
    desiredKeysByScopePrefix.set(scopePrefix, keys);
  }

  if (!DEVICE_ID_FILTER) {
    for (const [scopePrefix, desiredKeys] of desiredKeysByScopePrefix.entries()) {
      const existingKeys = kvList('SCOPED_REMOTE_DEVICES', scopePrefix);
      for (const record of existingKeys) {
        const keyName = normalizeOptionalString(record?.name);
        if (!keyName || desiredKeys.has(keyName)) {
          continue;
        }
        const keyParts = parseScopedRemoteDeviceKey(keyName);
        kvDelete('SCOPED_REMOTE_DEVICES', keyName);
        if (keyParts) {
          deleteScopedRemoteDeviceIndexes(keyParts.scopeType, keyParts.scopeId, keyParts.deviceId);
        }
      }
    }
  }

  if (!DEVICE_ID_FILTER) {
    const existingManagedScopedKeys = kvList('SCOPED_REMOTE_DEVICES', 'workspace-device:scope:');
    for (const record of existingManagedScopedKeys) {
      const keyName = normalizeOptionalString(record?.name);
      if (!keyName || desiredKeys.has(keyName)) {
        continue;
      }
      const raw = kvGet('SCOPED_REMOTE_DEVICES', keyName);
      if (!raw) {
        continue;
      }
      let parsed = null;
      try {
        parsed = JSON.parse(raw);
      } catch {
        continue;
      }
      if (parsed && parsed.managedByRegistry === true) {
        const keyParts = parseScopedRemoteDeviceKey(keyName);
        kvDelete('SCOPED_REMOTE_DEVICES', keyName);
        if (keyParts) {
          deleteScopedRemoteDeviceIndexes(keyParts.scopeType, keyParts.scopeId, keyParts.deviceId);
        }
      }
    }
  }

  console.log(
    `${DRY_RUN ? 'Dry run complete' : 'Registry sync complete'} for ${entries.length} device(s) and ${
      DEVICE_ID_FILTER ? 0 : workspaceSubdomainRegistrations.size
    } workspace subdomain(s).`
  );
};

await main();
