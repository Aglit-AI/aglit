#!/usr/bin/env node
'use strict';

// Offline only: this emits a reviewed write-set, never a KV write or a deployment.
// USER_TUNNELS has no compare-and-swap. Pausing sync is not a writer lock.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function check(condition, message) { if (!condition) throw Error(message); }
function object(value) { return value && typeof value === 'object' && !Array.isArray(value); }
function accountFolderKey(owner, group) {
  return 'folder-sync:v1:' + encodeURIComponent(owner) + ':' + group;
}
// This catalog is a reviewed export of the existing authenticated account registry,
// not a workspace-derived team guess. Its original bytes remain in the mapping backup.
function reviewedTeam(mapping, reviewed) {
  const legacy = Object.hasOwn(mapping.expected_source, 'workspace_id');
  if (!legacy && !Object.hasOwn(mapping, 'to_team_id')) return undefined;
  check(typeof mapping.to_team_id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(mapping.to_team_id), 'Reviewed actual team assignment required');
  check(Object.hasOwn(mapping, 'expected_group_team_id') &&
    (mapping.expected_group_team_id === null || typeof mapping.expected_group_team_id === 'string'), 'Original group team preimage required');
  const proof = reviewed.team_review;
  check(proof?.kind === 'aglit-account-folder-owned-team-review-v1' &&
    isDeepStrictEqual(proof.scope, reviewed.scope) && Array.isArray(proof.catalogs) &&
    Array.isArray(proof.workspace_team_mappings), 'Reviewed owned-team catalog required');
  const catalogs = proof.catalogs.filter(c => c.owner_user_id === mapping.owner_user_id);
  check(catalogs.length === 1, 'Missing or ambiguous account team catalog');
  const catalog = catalogs[0];
  check(typeof catalog.registry_value === 'string' && hash(catalog.registry_sha256) &&
    sha256(catalog.registry_value) === catalog.registry_sha256, 'Team catalog preimage differs');
  const registry = JSON.parse(catalog.registry_value);
  check(Array.isArray(registry.teams) && Array.isArray(registry.devices), 'Accepted registry teams and roster required');
  const teams = registry.teams.filter(t => t.team_id === mapping.to_team_id);
  check(teams.length === 1 && Array.isArray(teams[0].device_ids) &&
    teams[0].device_ids.includes(mapping.expected_source.device_id), 'Original source is not accepted by reviewed team');
  const devices = registry.devices.filter(d => d.device_id === mapping.expected_source.device_id);
  check(devices.length === 1 && devices[0].identity_fingerprint === mapping.expected_source.identity_fingerprint,
    'Original source roster identity differs');
  if (legacy) {
    const workspace = mapping.expected_source.workspace_id;
    check(typeof workspace === 'string' && workspace.length > 0, 'Legacy workspace preimage required');
    const assignments = proof.workspace_team_mappings.filter(row =>
      row.owner_user_id === mapping.owner_user_id && row.workspace_id === workspace);
    check(assignments.length === 1 && assignments[0].team_id === mapping.to_team_id,
      'Missing or ambiguous reviewed workspace-to-team assignment');
  }
  return mapping.to_team_id;
}
function migratedRecord(record, mapping, teamId) {
  check(object(record) && record.id === mapping.group_id, 'Group identity differs');
  check(record.employee_id === mapping.from_employee_id, 'Original employee identity differs');
  check(object(record.source) && isDeepStrictEqual(record.source, mapping.expected_source), 'Original source identity differs');
  check(Object.hasOwn(record.source, 'agent_id') !== Object.hasOwn(record.source, 'employee_id'), 'Ambiguous source employee field');
  if (teamId !== undefined) {
    check(mapping.expected_group_team_id === null ? !Object.hasOwn(record, 'team_id') : record.team_id === mapping.expected_group_team_id, 'Original group team identity differs');
  }
  const next = structuredClone(record);
  delete next.source.agent_id;
  next.source.employee_id = mapping.to_source_employee_id;
  next.employee_id = mapping.to_employee_id;
  if (teamId !== undefined) { delete next.source.workspace_id; next.team_id = teamId; }
  return next;
}
function createWriteSet(exported, reviewed) {
  check(exported?.kind === 'aglit-account-folder-registry-export-v1' && Array.isArray(exported.records), 'Expected exact registry export');
  check(reviewed?.kind === 'aglit-account-folder-registry-employee-mapping-v1' && Array.isArray(reviewed.migrations) && reviewed.migrations.length > 0, 'Reviewed external mapping required');
  check(typeof reviewed.naming_revision === 'string' && /^[a-f0-9]{40}$/.test(reviewed.naming_revision), 'Qualified naming revision required');
  check(object(exported.scope) && ['account_id', 'namespace_id', 'environment'].every(k => typeof exported.scope[k] === 'string' && exported.scope[k].length > 0), 'Exact deployment scope required');
  check(isDeepStrictEqual(exported.scope, reviewed.scope), 'Deployment scope differs');
  check(exported.binding === 'USER_TUNNELS', 'Only existing USER_TUNNELS registry supported');
  const records = new Map();
  for (const row of exported.records) {
    check(object(row) && typeof row.key === 'string' && typeof row.value === 'string' && !records.has(row.key), 'Invalid or duplicate exported key');
    records.set(row.key, row.value);
  }
  const seen = new Set(), writes = [];
  for (const mapping of reviewed.migrations) {
    check(object(mapping) && typeof mapping.owner_user_id === 'string' && mapping.owner_user_id.length > 0 && uuid(mapping.group_id), 'Exact owner and group required');
    const key = accountFolderKey(mapping.owner_user_id, mapping.group_id);
    check(mapping.key === key && !seen.has(key), 'Exact key differs or is duplicated');
    seen.add(key);
    check(hash(mapping.expected_sha256) && typeof mapping.from_employee_id === 'string' && object(mapping.expected_source), 'Expected original hash and identities required');
    check(uuid(mapping.to_employee_id) && uuid(mapping.to_source_employee_id), 'Externally assigned employee UUIDs required');
    const teamId = reviewedTeam(mapping, reviewed);
    const raw = records.get(key);
    check(raw !== undefined, 'Exact exported key missing');
    const oldHash = sha256(raw), record = JSON.parse(raw);
    if (mapping.expected_after_sha256 === oldHash) {
      check(hash(mapping.expected_after_sha256) && record.id === mapping.group_id && record.employee_id === mapping.to_employee_id &&
        record.source?.employee_id === mapping.to_source_employee_id && !Object.hasOwn(record.source, 'agent_id'), 'Already-migrated identity differs');
      const expectedSource = { ...mapping.expected_source };
      delete expectedSource.agent_id;
      expectedSource.employee_id = mapping.to_source_employee_id;
      if (teamId !== undefined) {
        delete expectedSource.workspace_id;
        check(record.team_id === teamId, 'Already-migrated team identity differs');
      }
      check(isDeepStrictEqual(record.source, expectedSource), 'Already-migrated source identity differs');
      writes.push({ key, state: 'already-migrated', expected_sha256: oldHash });
      continue;
    }
    check(oldHash === mapping.expected_sha256, 'Export drift: old hash differs');
    const next = migratedRecord(record, mapping, teamId), value = JSON.stringify(next);
    writes.push({ key, state: 'planned', expected_sha256: oldHash, value_sha256: sha256(value), value,
      preserved_group_id: record.id, original_value: raw });
  }
  return {
    kind: 'aglit-account-folder-registry-reviewed-write-set-v1',
    mode: 'offline-export-only', binding: 'USER_TUNNELS', scope: exported.scope,
    naming_revision: reviewed.naming_revision, mapping_sha256: sha256(JSON.stringify(reviewed)), writes,
    live_apply_supported: false,
    execution_requirements: [
      'Establish authoritative quiescence of ALL registry writers; device pause alone is insufficient.',
      'Verify exact account/namespace/environment/key, current raw hash and original source identity again.',
      'Retain protected original values and reviewed mappings before any separately authorized write.',
      'KV read/write/read is NOT compare-and-swap; do not write without an exclusive writer window.',
      'Verify exact new bytes and unchanged identities after writes; keep peers paused until coordinated runtime/schema adoption.'
    ]
  };
}
function readStable(file) {
  const before = fs.lstatSync(file);
  check(before.isFile() && !before.isSymbolicLink() && before.nlink === 1 && before.size <= 16 * 1024 * 1024, 'Bounded regular input file required');
  const bytes = fs.readFileSync(file), after = fs.lstatSync(file);
  check(before.dev === after.dev && before.ino === after.ino && after.nlink === 1 && before.size === after.size && before.mtimeMs === after.mtimeMs, 'Input changed while read');
  return bytes;
}
function privateDirectory(directory) {
  check(path.isAbsolute(directory), 'Absolute private output directory required');
  const root = path.resolve(__dirname, '../../..');
  check(directory !== root && !directory.startsWith(root + path.sep), 'Retained registry data must stay outside source');
  let current = path.parse(directory).root;
  for (const component of directory.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    if (fs.existsSync(current)) check(fs.lstatSync(current).isDirectory() && !fs.lstatSync(current).isSymbolicLink(), 'Output directory symlink or non-directory denied');
    else fs.mkdirSync(current, { mode: 0o700 });
  }
  const stat = fs.statSync(directory);
  if (process.platform !== 'win32') check(stat.uid === process.getuid() && (stat.mode & 0o077) === 0, 'Private owner-only output directory required');
}
function writeOnce(file, bytes) {
  try { fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const stat = fs.lstatSync(file);
    check(stat.isFile() && !stat.isSymbolicLink() && (process.platform === 'win32' || stat.uid === process.getuid() && (stat.mode & 0o077) === 0), 'Unsafe existing evidence file');
    check(fs.readFileSync(file).equals(Buffer.from(bytes)), 'Existing evidence differs; never overwrite');
  }
}
function main(args) {
  check(!args.includes('--apply'), 'Live apply is intentionally unavailable; KV has no writer exclusion');
  check(process.platform !== 'win32', 'Windows private output custody is not supported; use the authorized Mac operator');
  const allowed = new Set(['--export', '--mapping', '--output-dir']);
  check(args.length === 6, 'Usage: --export ABS_JSON --mapping ABS_JSON --output-dir ABS_PRIVATE_DIR (offline only)');
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    check(allowed.has(args[i]) && !Object.hasOwn(options, args[i]) && typeof args[i + 1] === 'string', 'Unknown or duplicate option');
    options[args[i]] = args[i + 1];
  }
  check(Object.keys(options).length === 3, 'All three options required');
  check(Object.values(options).every(value => path.isAbsolute(value)), 'Absolute input and output paths required');
  const exportBytes = readStable(options['--export']), mappingBytes = readStable(options['--mapping']);
  const writeSet = createWriteSet(JSON.parse(exportBytes), JSON.parse(mappingBytes));
  // Re-read both inputs before materializing evidence. No live KV access occurs.
  check(readStable(options['--export']).equals(exportBytes) && readStable(options['--mapping']).equals(mappingBytes), 'Input drift before export');
  const output = path.resolve(options['--output-dir']);
  privateDirectory(output);
  writeOnce(path.join(output, 'original-export.json'), exportBytes);
  writeOnce(path.join(output, 'reviewed-mapping.json'), mappingBytes);
  writeOnce(path.join(output, 'write-set.json'), JSON.stringify(writeSet, null, 2) + '\n');
  console.log(JSON.stringify({ mode: writeSet.mode, planned: writeSet.writes.filter(r => r.state === 'planned').length,
    alreadyMigrated: writeSet.writes.filter(r => r.state === 'already-migrated').length, liveWrites: 0 }));
}
module.exports = { createWriteSet, accountFolderKey, sha256, main };
if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error instanceof SyntaxError ? 'Invalid JSON input' : error.message); process.exitCode = 1; }
}
