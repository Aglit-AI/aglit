#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PACKAGE_DIR = path.resolve(__dirname, '..');
const GENERATED_WORKSPACES_PATH = path.resolve(
  PACKAGE_DIR,
  'src/worker/generated-enterprise-workspaces.json'
);
const MANAGED_DEVICE_REGISTRY_PATH = path.resolve(
  PACKAGE_DIR,
  'src/worker/managed-device-registry.json'
);
const WRANGLER_CWD = PACKAGE_DIR;
const require = createRequire(import.meta.url);
const KV_BINDING = 'MODEL_COMPANY_ALLOWLIST';
const COMPANY_KEY_PREFIX = 'company:';
const DEMO_ACCOUNT_KEY_PREFIX = 'demo-account:';
const DEVICE_KEY_PREFIX = 'device:';
const DRY_RUN = process.argv.includes('--dry-run');
const LOCAL = process.argv.includes('--local');
const deviceFilterIndex = process.argv.indexOf('--device-id');
const DEVICE_ID_FILTER = deviceFilterIndex < 0 ? '' : process.argv[deviceFilterIndex + 1]?.trim();
if (deviceFilterIndex >= 0 && (!DEVICE_ID_FILTER || DEVICE_ID_FILTER.startsWith('--'))) {
  throw new Error('--device-id requires an explicit device ID');
}
const LOCAL_PERSIST_PATH = '.wrangler/state/dev';

const shellQuote = value => `'${String(value).replace(/'/g, `'\\''`)}'`;
const WRANGLER_MAX_ATTEMPTS = 4;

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
        const wranglerPackagePath = require.resolve('wrangler/package.json');
        const wranglerBin = require(wranglerPackagePath).bin.wrangler;
        return execFileSync(process.execPath, [
          path.resolve(path.dirname(wranglerPackagePath), wranglerBin),
          ...args,
        ], {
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

const kvTargetArgs = () => (LOCAL ? ['--local', '--persist-to', LOCAL_PERSIST_PATH] : ['--remote']);

const kvList = prefix =>
  parseJsonOutput(
    runWrangler([
      'kv',
      'key',
      'list',
      '--binding',
      KV_BINDING,
      ...kvTargetArgs(),
      ...(prefix ? ['--prefix', prefix] : []),
    ])
  ) ?? [];

const kvPut = (key, value) => {
  if (DRY_RUN) {
    console.log(`[dry-run] put ${KV_BINDING} ${key} ${value}`);
    return;
  }
  runWrangler(['kv', 'key', 'put', '--binding', KV_BINDING, ...kvTargetArgs(), key, value]);
  console.log(`put ${KV_BINDING} ${key}`);
};

const kvDelete = key => {
  if (DRY_RUN) {
    console.log(`[dry-run] delete ${KV_BINDING} ${key}`);
    return;
  }
  runWrangler(['kv', 'key', 'delete', '--binding', KV_BINDING, ...kvTargetArgs(), key]);
  console.log(`delete ${KV_BINDING} ${key}`);
};

const syncLocalRecords = (desiredRecords, existingKeys) => {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-model-allowlist-'));
  try {
    const putPath = path.join(temporaryDirectory, 'put.json');
    fs.writeFileSync(
      putPath,
      JSON.stringify(
        [...desiredRecords].map(([key, record]) => ({ key, value: JSON.stringify(record) }))
      )
    );
    runWrangler(['kv', 'bulk', 'put', putPath, '--binding', KV_BINDING, ...kvTargetArgs()]);

    const staleKeys = [...existingKeys].filter(key => !desiredRecords.has(key));
    if (staleKeys.length > 0) {
      const deletePath = path.join(temporaryDirectory, 'delete.json');
      fs.writeFileSync(deletePath, JSON.stringify(staleKeys));
      runWrangler([
        'kv',
        'bulk',
        'delete',
        deletePath,
        '--force',
        '--binding',
        KV_BINDING,
        ...kvTargetArgs(),
      ]);
    }
  } finally {
    fs.rmSync(temporaryDirectory, { force: true, recursive: true });
  }
  console.log(`synced ${desiredRecords.size} ${KV_BINDING} local record(s)`);
};

const normalizeCompanyId = value =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim().toLowerCase() : '';

const normalizeEmail = value =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim().toLowerCase() : '';

const getEmailDomain = email => {
  const normalized = normalizeEmail(email);
  const atIndex = normalized.lastIndexOf('@');
  if (atIndex < 0 || atIndex === normalized.length - 1) {
    return '';
  }
  return normalized.slice(atIndex + 1);
};

const normalizeEmailPattern = value =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim().toLowerCase() : '';

const normalizeModelAccountPoolId = value =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim().toLowerCase() : '';

const emailDomainFromPattern = pattern => {
  const normalized = normalizeEmailPattern(pattern);
  if (!normalized.startsWith('*@')) {
    return '';
  }
  return normalizeCompanyId(normalized.slice(2));
};

const isExactEmailPattern = pattern => {
  const normalized = normalizeEmailPattern(pattern);
  return normalized.includes('@') && !normalized.includes('*');
};

const readGeneratedWorkspaces = () => {
  const raw = JSON.parse(fs.readFileSync(GENERATED_WORKSPACES_PATH, 'utf8'));
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Invalid generated workspaces file: ${GENERATED_WORKSPACES_PATH}`);
  }
  if (!Array.isArray(raw.companies)) {
    throw new Error(`Missing companies array: ${GENERATED_WORKSPACES_PATH}`);
  }
  if (!Array.isArray(raw.workspaces)) {
    throw new Error(`Missing workspaces array: ${GENERATED_WORKSPACES_PATH}`);
  }
  return raw;
};

const readManagedDeviceRegistry = () => {
  if (!fs.existsSync(MANAGED_DEVICE_REGISTRY_PATH)) {
    return [];
  }
  const raw = JSON.parse(fs.readFileSync(MANAGED_DEVICE_REGISTRY_PATH, 'utf8'));
  if (!Array.isArray(raw)) {
    throw new Error(`Managed device registry is not an array: ${MANAGED_DEVICE_REGISTRY_PATH}`);
  }
  return raw.filter(entry => entry && typeof entry === 'object');
};

const collectWorkspaceCompanies = device => {
  const companies = new Map();
  const workspaces = Array.isArray(device.workspaces) ? device.workspaces : [];
  for (const workspace of workspaces) {
    if (!workspace || typeof workspace !== 'object') {
      continue;
    }
    const companyId = normalizeCompanyId(workspace.companyId);
    if (!companyId) {
      continue;
    }
    companies.set(companyId, {
      id: companyId,
      name:
        typeof workspace.companyName === 'string' && workspace.companyName.trim().length > 0
          ? workspace.companyName.trim()
          : companyId,
    });
  }
  return companies;
};

const addCompanyRecord = (records, company, tier = 'business') => {
  const companyId = normalizeCompanyId(company?.id ?? company?.companyId);
  if (!companyId) {
    return;
  }
  const key = `${COMPANY_KEY_PREFIX}${companyId}`;
  const existing = records.get(key);
  records.set(key, {
    company: {
      id: companyId,
      name:
        typeof company?.name === 'string' && company.name.trim().length > 0
          ? company.name.trim()
          : typeof company?.companyName === 'string' && company.companyName.trim().length > 0
            ? company.companyName.trim()
            : existing?.company?.name || companyId,
    },
    tier: existing?.tier === 'demo' || tier === 'demo' ? 'demo' : 'business',
  });
};

const buildRecords = generated => {
  const demoCompanyIds = new Set(
    generated.workspaces
      .filter(workspace => workspace && typeof workspace === 'object' && workspace.isDemoComputer)
      .map(workspace => normalizeCompanyId(workspace.companyId))
      .filter(Boolean)
  );

  const records = new Map();
  for (const company of generated.companies) {
    if (!company || typeof company !== 'object') {
      continue;
    }
    const companyId = normalizeCompanyId(company.companyId);
    const companyName =
      typeof company.companyName === 'string' && company.companyName.trim().length > 0
        ? company.companyName.trim()
        : companyId;
    if (!companyId) {
      continue;
    }
    addCompanyRecord(
      records,
      { id: companyId, name: companyName },
      demoCompanyIds.has(companyId) ? 'demo' : 'business'
    );
  }

  const managedDevices = readManagedDeviceRegistry();
  for (const device of managedDevices) {
    const deviceId =
      typeof device.deviceId === 'string' && device.deviceId.trim().length > 0
        ? device.deviceId.trim()
        : '';
    const rolloutEnabled = device.rolloutEnabled === true;
    const workspaceCompanies = collectWorkspaceCompanies(device);
    const deviceCompanyIds = new Set(workspaceCompanies.keys());
    const deviceEmailPatterns = new Set();
    const demoAccounts = new Map();

    for (const company of workspaceCompanies.values()) {
      addCompanyRecord(records, company, 'business');
    }

    const addEmailPattern = (pattern, workspaceCompany = null) => {
      const normalized = normalizeEmailPattern(pattern);
      if (!normalized) {
        return;
      }
      deviceEmailPatterns.add(normalized);
      const patternDomain = emailDomainFromPattern(normalized);
      if (patternDomain) {
        addCompanyRecord(records, {
          id: patternDomain,
          name: workspaceCompanies.get(patternDomain)?.name || patternDomain,
        });
      }
      if (!isExactEmailPattern(normalized)) {
        return;
      }
      const email = normalizeEmail(normalized);
      const emailDomain = getEmailDomain(email);
      const company =
        workspaceCompany ||
        workspaceCompanies.get(emailDomain) ||
        workspaceCompanies.values().next().value ||
        (emailDomain
          ? {
              id: emailDomain,
              name: emailDomain,
            }
          : null);
      if (!company?.id) {
        return;
      }
      demoAccounts.set(email, {
        email,
        company: {
          id: normalizeCompanyId(company.id),
          name: company.name || normalizeCompanyId(company.id),
        },
      });
    };

    for (const pattern of Array.isArray(device.remoteAccessAllowedEmailPatterns)
      ? device.remoteAccessAllowedEmailPatterns
      : []) {
      addEmailPattern(pattern);
    }
    for (const workspace of Array.isArray(device.workspaces) ? device.workspaces : []) {
      if (!workspace || typeof workspace !== 'object') {
        continue;
      }
      const workspaceCompanyId = normalizeCompanyId(workspace.companyId);
      const workspaceCompany = workspaceCompanyId
        ? (workspaceCompanies.get(workspaceCompanyId) ?? {
            id: workspaceCompanyId,
            name:
              typeof workspace.companyName === 'string' && workspace.companyName.trim().length > 0
                ? workspace.companyName.trim()
                : workspaceCompanyId,
          })
        : null;
      for (const pattern of Array.isArray(workspace.remoteAccessAllowedEmailPatterns)
        ? workspace.remoteAccessAllowedEmailPatterns
        : []) {
        addEmailPattern(pattern, workspaceCompany);
      }
    }


    for (const [email, demoAccount] of demoAccounts) {
      const key = `${DEMO_ACCOUNT_KEY_PREFIX}${email}`;
      const existing = records.get(key);
      const deviceIds = new Set(Array.isArray(existing?.deviceIds) ? existing.deviceIds : []);
      if (rolloutEnabled && deviceId) {
        deviceIds.add(deviceId);
      }
      const allowedCompanyIds = new Set(
        Array.isArray(existing?.allowedCompanyIds) ? existing.allowedCompanyIds : []
      );
      allowedCompanyIds.add(demoAccount.company.id);
      records.set(key, {
        ...demoAccount,
        tier: 'demo',
        allowedCompanyIds: [...allowedCompanyIds].sort(),
        deviceIds: [...deviceIds].sort(),
      });
    }

    if (rolloutEnabled && deviceId) {
      const modelAccountPoolId = normalizeModelAccountPoolId(device.modelAccountPoolId);
      records.set(`${DEVICE_KEY_PREFIX}${deviceId}`, {
        deviceId,
        platform:
          typeof device.platform === 'string' && device.platform.trim().length > 0
            ? device.platform.trim()
            : undefined,
        tags: Array.isArray(device.tags)
          ? device.tags
              .map(value => String(value).trim())
              .filter(Boolean)
              .sort()
          : [],
        companies: [...deviceCompanyIds]
          .sort()
          .map(companyId => workspaceCompanies.get(companyId))
          .filter(Boolean),
        demoAccounts: [...demoAccounts.keys()].sort(),
        emailPatterns: [...deviceEmailPatterns].sort(),
        ...(modelAccountPoolId ? { modelAccountPoolId } : {}),
        enabled: true,
      });
    }
  }
  return records;
};

export const validateDeviceCompanyScope = (registry, deviceId) => {
  const device = registry.find(entry => entry.deviceId === deviceId);
  const companyId = normalizeCompanyId(device?.remoteAccess?.companyId);
  if (
    !device ||
    device.rolloutEnabled !== true ||
    device.remoteAccess?.enabled !== true ||
    device.remoteAccess?.scopeType !== 'company' ||
    normalizeCompanyId(device.remoteAccess.scopeId) !== companyId ||
    !companyId ||
    [...collectWorkspaceCompanies(device).keys()].some(id => id !== companyId)
  ) {
    throw new Error(`Device requires one verified enabled company scope: ${deviceId}`);
  }
  return companyId;
};

export const selectDeviceRecords = (records, registry, deviceId) => {
  const companyId = validateDeviceCompanyScope(registry, deviceId);
  const keys = [`${COMPANY_KEY_PREFIX}${companyId}`, `${DEVICE_KEY_PREFIX}${deviceId}`];
  if (keys.some(key => !records.has(key))) {
    throw new Error(`Missing allowlist records for device: ${deviceId}`);
  }
  return new Map(keys.map(key => [key, records.get(key)]));
};

const main = () => {
  const generated = readGeneratedWorkspaces();
  const allRecords = buildRecords(generated);
  const desiredRecords = DEVICE_ID_FILTER
    ? selectDeviceRecords(allRecords, readManagedDeviceRegistry(), DEVICE_ID_FILTER)
    : allRecords;

  if (DRY_RUN) {
    console.log(
      `Would sync ${desiredRecords.size} ${KV_BINDING} record(s) from ${path.relative(
        PACKAGE_DIR,
        GENERATED_WORKSPACES_PATH
      )} and ${path.relative(PACKAGE_DIR, MANAGED_DEVICE_REGISTRY_PATH)}`
    );
    for (const [key, record] of desiredRecords) {
      kvPut(key, JSON.stringify(record));
    }
    return;
  }

  // Exact-device sync never inventories or deletes unrelated/stale keys, including local KV.
  if (DEVICE_ID_FILTER) {
    for (const [key, record] of desiredRecords) kvPut(key, JSON.stringify(record));
    console.log(`synced ${desiredRecords.size} ${KV_BINDING} scoped record(s)`);
    return;
  }

  const existingKeys = new Set(
    [COMPANY_KEY_PREFIX, DEMO_ACCOUNT_KEY_PREFIX, DEVICE_KEY_PREFIX].flatMap(prefix =>
      kvList(prefix)
        .map(entry => entry.name)
        .filter(Boolean)
    )
  );
  if (LOCAL) {
    syncLocalRecords(desiredRecords, existingKeys);
    return;
  }
  for (const [key, record] of desiredRecords) {
    kvPut(key, JSON.stringify(record));
    existingKeys.delete(key);
  }
  for (const staleKey of existingKeys) {
    kvDelete(staleKey);
  }
  console.log(`synced ${desiredRecords.size} ${KV_BINDING} record(s)`);
};

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) main();
