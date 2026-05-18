#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const REGISTRY_PATH = path.join(
  REPO_ROOT,
  'packages',
  'public-api',
  'src',
  'worker',
  'managed-device-registry.json'
);
const SYNC_SCRIPT_PATH = path.join(
  REPO_ROOT,
  'packages',
  'public-api',
  'scripts',
  'sync-managed-device-registry-to-kv.mjs'
);

const args = process.argv.slice(2);

const hasFlag = flag => args.includes(flag);

const getArg = flag => {
  const index = args.indexOf(flag);
  if (index === -1) {
    return '';
  }
  const value = args[index + 1] ?? '';
  return typeof value === 'string' ? value.trim() : '';
};

const normalizeEmailLike = value =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim().toLowerCase() : '';

const normalizeString = value =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : '';

const normalizeTags = raw =>
  typeof raw === 'string'
    ? raw
        .split(',')
        .map(tag => tag.trim())
        .filter(Boolean)
    : [];

const readRegistry = () => {
  const raw = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8'));
  if (!Array.isArray(raw)) {
    throw new Error(`Managed device registry is not an array: ${REGISTRY_PATH}`);
  }
  return raw;
};

const writeRegistry = registry => {
  fs.writeFileSync(REGISTRY_PATH, `${JSON.stringify(registry, null, 2)}\n`, 'utf8');
};

const ensurePattern = (list, pattern) => {
  const normalized = Array.isArray(list)
    ? list
        .map(entry => normalizeEmailLike(entry))
        .filter(Boolean)
    : [];
  if (!normalized.includes(pattern)) {
    normalized.push(pattern);
  }
  return normalized;
};

const matchesWorkspaceSelector = (workspace, selector) => {
  if (!workspace || typeof workspace !== 'object') {
    return false;
  }
  const workspaceId = normalizeString(workspace.workspaceId);
  const slug = normalizeString(workspace.slug);
  const companyId = normalizeString(workspace.companyId).toLowerCase();

  if (selector.workspaceId && workspaceId === selector.workspaceId) {
    return true;
  }
  if (selector.workspaceSlug && slug === selector.workspaceSlug) {
    return true;
  }
  if (selector.companyId && companyId === selector.companyId) {
    return true;
  }
  return false;
};

const syncDeviceToKv = deviceId => {
  execFileSync(
    process.execPath,
    [SYNC_SCRIPT_PATH, '--device-id', deviceId],
    {
      cwd: REPO_ROOT,
      stdio: 'inherit',
      env: process.env,
    }
  );
};

const main = () => {
  const pattern = normalizeEmailLike(getArg('--email') || getArg('--pattern'));
  if (!pattern) {
    throw new Error('Missing required --email <email-or-pattern>');
  }

  const managedDeviceId = normalizeString(getArg('--managed-device'));
  const managedHostId = normalizeString(getArg('--managed-host'));
  const os = normalizeString(getArg('--os')).toLowerCase();
  const tags = normalizeTags(getArg('--tags'));
  const workspaceSelector = {
    workspaceId: normalizeString(getArg('--workspace-id')),
    workspaceSlug: normalizeString(getArg('--workspace-slug')),
    companyId: normalizeString(getArg('--company-id')).toLowerCase(),
  };
  const hasWorkspaceSelector = Boolean(
    workspaceSelector.workspaceId || workspaceSelector.workspaceSlug || workspaceSelector.companyId
  );

  const includeWorkspaces = hasWorkspaceSelector || hasFlag('--include-workspaces');
  const deviceOnly = hasFlag('--device-only');
  const dryRun = hasFlag('--dry-run');
  const skipKvSync = hasFlag('--skip-kv-sync');
  const allowAll = hasFlag('--all-devices');

  if (!managedDeviceId && !managedHostId && !os && tags.length === 0 && !allowAll) {
    throw new Error(
      'Refusing broad update. Provide at least one selector (--managed-device/--managed-host/--os/--tags) or pass --all-devices.'
    );
  }

  const registry = readRegistry();
  const selected = registry.filter(entry => {
    if (!entry || typeof entry !== 'object') {
      return false;
    }
    if (managedDeviceId && normalizeString(entry.deviceId) !== managedDeviceId) {
      return false;
    }
    if (managedHostId && normalizeString(entry.dns) !== managedHostId) {
      return false;
    }
    if (os && normalizeString(entry.platform).toLowerCase() !== os) {
      return false;
    }
    if (tags.length > 0) {
      const entryTags = Array.isArray(entry.tags)
        ? entry.tags.map(tag => normalizeString(tag))
        : [];
      if (!tags.every(tag => entryTags.includes(tag))) {
        return false;
      }
    }
    return true;
  });

  if (selected.length === 0) {
    throw new Error('No managed devices matched the provided selectors.');
  }

  const summary = [];
  for (const device of selected) {
    const deviceId = normalizeString(device.deviceId) || '(missing-device-id)';
    const deviceName = normalizeString(device.deviceName) || deviceId;

    const beforeDevicePatterns = Array.isArray(device.remoteAccessAllowedEmailPatterns)
      ? device.remoteAccessAllowedEmailPatterns
      : [];
    const nextDevicePatterns = ensurePattern(beforeDevicePatterns, pattern);
    const devicePatternAdded = nextDevicePatterns.length !== beforeDevicePatterns.length;

    if (devicePatternAdded) {
      device.remoteAccessAllowedEmailPatterns = nextDevicePatterns;
    }

    let updatedWorkspaces = 0;
    if (!deviceOnly) {
      const workspaces = Array.isArray(device.workspaces) ? device.workspaces : [];
      for (const workspace of workspaces) {
        const shouldUpdateWorkspace =
          includeWorkspaces ||
          (hasWorkspaceSelector && matchesWorkspaceSelector(workspace, workspaceSelector));
        if (!shouldUpdateWorkspace) {
          continue;
        }
        if (hasWorkspaceSelector && !matchesWorkspaceSelector(workspace, workspaceSelector)) {
          continue;
        }
        const existing = Array.isArray(workspace.remoteAccessAllowedEmailPatterns)
          ? workspace.remoteAccessAllowedEmailPatterns
          : [];
        const next = ensurePattern(existing, pattern);
        if (next.length !== existing.length) {
          workspace.remoteAccessAllowedEmailPatterns = next;
          updatedWorkspaces += 1;
        }
      }
    }

    summary.push({
      deviceId,
      deviceName,
      devicePatternAdded,
      updatedWorkspaces,
    });
  }

  if (dryRun) {
    console.log('[dry-run] Planned updates:');
    console.log(JSON.stringify({ pattern, summary }, null, 2));
    return;
  }

  writeRegistry(registry);
  console.log(`Updated managed registry: ${path.relative(REPO_ROOT, REGISTRY_PATH)}`);

  const deviceIdsToSync = Array.from(
    new Set(
      selected
        .map(device => normalizeString(device.deviceId))
        .filter(Boolean)
    )
  );

  if (!skipKvSync && deviceIdsToSync.length > 0) {
    for (const deviceId of deviceIdsToSync) {
      console.log(`Syncing ${deviceId} to SCOPED_REMOTE_DEVICES...`);
      syncDeviceToKv(deviceId);
    }
  }

  console.log('Done.');
  console.log(JSON.stringify({ pattern, summary, syncedDeviceIds: skipKvSync ? [] : deviceIdsToSync }, null, 2));
};

main();
