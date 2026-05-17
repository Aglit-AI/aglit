#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PACKAGE_DIR = path.resolve(__dirname, '..');
const WRITE = process.argv.includes('--write');
const NOW_ISO = new Date().toISOString();

const MEMBERSHIP_SCOPE_PREFIX = 'company-membership-scope:';
const MEMBERSHIP_USER_PREFIX = 'company-membership-user:';
const MEMBERSHIP_USER_INDEX_PREFIX = 'company-membership-index:user:';
const MEMBERSHIP_COMPANY_INDEX_PREFIX = 'company-membership-index:company:';

const VALID_SCOPE_TYPES = new Set(['company', 'organization', 'team']);
const VALID_ROLES = new Set(['company_admin', 'organization_admin', 'team_admin', 'member']);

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
    runWrangler(['kv', 'key', 'list', '--binding', 'USER_REGISTRY', '--remote', '--prefix', prefix])
  ) ?? [];

const kvGet = key => {
  try {
    const output = runWrangler(['kv', 'key', 'get', '--binding', 'USER_REGISTRY', '--remote', key]);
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
    console.log(`[dry-run] put USER_REGISTRY ${key}`);
    return;
  }
  runWrangler(['kv', 'key', 'put', '--binding', 'USER_REGISTRY', '--remote', key, value]);
  console.log(`put USER_REGISTRY ${key}`);
};

const normalizeCompanyDomain = value => {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return normalized || null;
};

const membershipUserIndexKey = userId =>
  `${MEMBERSHIP_USER_INDEX_PREFIX}${encodeURIComponent(userId.trim())}`;

const membershipCompanyIndexKey = companyId =>
  `${MEMBERSHIP_COMPANY_INDEX_PREFIX}${encodeURIComponent(
    normalizeCompanyDomain(companyId) ?? companyId.trim()
  )}`;

const parseUserMembershipKey = keyName => {
  if (!keyName.startsWith(MEMBERSHIP_USER_PREFIX)) {
    return null;
  }
  const parts = keyName.slice(MEMBERSHIP_USER_PREFIX.length).split(':');
  if (parts.length < 4) {
    return null;
  }
  const [userId, scopeType, scopeId, role] = parts;
  if (!userId || !VALID_SCOPE_TYPES.has(scopeType) || !scopeId || !VALID_ROLES.has(role)) {
    return null;
  }
  return { userId, scopeType, scopeId, role };
};

const parseScopeMembershipKey = keyName => {
  if (!keyName.startsWith(MEMBERSHIP_SCOPE_PREFIX)) {
    return null;
  }
  const parts = keyName.slice(MEMBERSHIP_SCOPE_PREFIX.length).split(':');
  if (parts.length < 4) {
    return null;
  }
  const [scopeType, scopeId, userId, role] = parts;
  if (!userId || !VALID_SCOPE_TYPES.has(scopeType) || !scopeId || !VALID_ROLES.has(role)) {
    return null;
  }
  return { userId, scopeType, scopeId, role };
};

const parseMembershipJson = (raw, keyName) => {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    const inferred = parseUserMembershipKey(keyName) ?? parseScopeMembershipKey(keyName) ?? {};
    const userId =
      typeof parsed.userId === 'string' && parsed.userId.trim()
        ? parsed.userId.trim()
        : inferred.userId;
    const scopeType =
      typeof parsed.scopeType === 'string' && VALID_SCOPE_TYPES.has(parsed.scopeType)
        ? parsed.scopeType
        : inferred.scopeType;
    const scopeId =
      typeof parsed.scopeId === 'string' && parsed.scopeId.trim()
        ? parsed.scopeId.trim()
        : inferred.scopeId;
    const role =
      typeof parsed.role === 'string' && VALID_ROLES.has(parsed.role) ? parsed.role : inferred.role;
    const companyId = normalizeCompanyDomain(parsed.companyId);
    if (!userId || !scopeType || !scopeId || !role || !companyId) {
      return null;
    }
    return {
      ...parsed,
      userId,
      scopeType,
      scopeId,
      role,
      companyId,
    };
  } catch {
    return null;
  }
};

const sameMembership = (left, right) =>
  left.userId === right.userId &&
  left.scopeType === right.scopeType &&
  left.scopeId === right.scopeId &&
  left.role === right.role;

const pushMembership = (items, membership) => {
  const index = items.findIndex(existing => sameMembership(existing, membership));
  if (index >= 0) {
    items[index] = membership;
  } else {
    items.push(membership);
  }
};

const main = () => {
  const byUser = new Map();
  const byCompany = new Map();
  let scanned = 0;
  let skipped = 0;

  const keys = [...kvList(MEMBERSHIP_USER_PREFIX), ...kvList(MEMBERSHIP_SCOPE_PREFIX)];
  const seenKeys = new Set();

  for (const entry of keys) {
    const keyName = typeof entry?.name === 'string' ? entry.name : '';
    if (!keyName || seenKeys.has(keyName)) {
      continue;
    }
    seenKeys.add(keyName);
    scanned += 1;
    const membership = parseMembershipJson(kvGet(keyName), keyName);
    if (!membership) {
      skipped += 1;
      continue;
    }

    const userMemberships = byUser.get(membership.userId) ?? [];
    pushMembership(userMemberships, membership);
    byUser.set(membership.userId, userMemberships);

    const companyId = normalizeCompanyDomain(membership.companyId);
    const companyMemberships = byCompany.get(companyId) ?? [];
    pushMembership(companyMemberships, membership);
    byCompany.set(companyId, companyMemberships);
  }

  for (const [userId, memberships] of byUser.entries()) {
    kvPut(
      membershipUserIndexKey(userId),
      JSON.stringify({ version: 1, userId, memberships, updatedAt: NOW_ISO })
    );
  }

  for (const [companyId, memberships] of byCompany.entries()) {
    kvPut(
      membershipCompanyIndexKey(companyId),
      JSON.stringify({ version: 1, companyId, memberships, updatedAt: NOW_ISO })
    );
  }

  console.log(
    `${WRITE ? 'Backfilled' : 'Dry run'} ${byUser.size} user membership index(es) and ${
      byCompany.size
    } company membership index(es) from ${scanned} legacy membership key(s). Skipped ${skipped}.`
  );
  if (!WRITE) {
    console.log('Re-run with --write to apply the KV migration.');
  }
};

main();
