#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PACKAGE_DIR = path.resolve(__dirname, '..');
const GENERATED_WORKSPACES_PATH = path.resolve(
  PACKAGE_DIR,
  'src/worker/generated-enterprise-workspaces.json'
);
const WRANGLER_CWD = PACKAGE_DIR;
const KV_BINDING = 'MODEL_COMPANY_ALLOWLIST';
const KEY_PREFIX = 'company:';
const DRY_RUN = process.argv.includes('--dry-run');

const shellQuote = value => `'${String(value).replace(/'/g, `'\\''`)}'`;

const runWrangler = args => {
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
      KV_BINDING,
      '--remote',
      ...(prefix ? ['--prefix', prefix] : []),
    ])
  ) ?? [];

const kvPut = (key, value) => {
  if (DRY_RUN) {
    console.log(`[dry-run] put ${KV_BINDING} ${key} ${value}`);
    return;
  }
  runWrangler(['kv', 'key', 'put', '--binding', KV_BINDING, '--remote', key, value]);
  console.log(`put ${KV_BINDING} ${key}`);
};

const kvDelete = key => {
  if (DRY_RUN) {
    console.log(`[dry-run] delete ${KV_BINDING} ${key}`);
    return;
  }
  runWrangler(['kv', 'key', 'delete', '--binding', KV_BINDING, '--remote', key]);
  console.log(`delete ${KV_BINDING} ${key}`);
};

const normalizeCompanyId = value =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim().toLowerCase() : '';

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
    records.set(`${KEY_PREFIX}${companyId}`, {
      company: {
        id: companyId,
        name: companyName,
      },
      tier: demoCompanyIds.has(companyId) ? 'demo' : 'business',
    });
  }
  return records;
};

const main = () => {
  const generated = readGeneratedWorkspaces();
  const desiredRecords = buildRecords(generated);

  if (DRY_RUN) {
    console.log(
      `Would sync ${desiredRecords.size} ${KV_BINDING} record(s) from ${path.relative(
        PACKAGE_DIR,
        GENERATED_WORKSPACES_PATH
      )}`
    );
    for (const [key, record] of desiredRecords) {
      kvPut(key, JSON.stringify(record));
    }
    return;
  }

  const existingKeys = new Set(kvList(KEY_PREFIX).map(entry => entry.name).filter(Boolean));
  for (const [key, record] of desiredRecords) {
    kvPut(key, JSON.stringify(record));
    existingKeys.delete(key);
  }
  for (const staleKey of existingKeys) {
    kvDelete(staleKey);
  }
  console.log(`synced ${desiredRecords.size} ${KV_BINDING} record(s)`);
};

main();
