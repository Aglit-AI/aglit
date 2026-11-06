'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createWriteSet, accountFolderKey, sha256 } = require('./migrate-account-folder-registry-employee-ids.cjs');
const GROUP = '7bec5192-1a12-48e2-9a6d-aa2cf972336f';
const EMPLOYEE = '7c6b27b5-177b-4ac1-a544-0d75d82a94cf';
const SOURCE_EMPLOYEE = 'f69ce082-5ccc-42d1-b078-3b5bb17421ff';
function fixture() {
  const source = { device_id: 'original-device', agent_id: 'root-agent', folder_id: 'original-folder',
    identity_fingerprint: 'a'.repeat(64), workspace_id: 'original-workspace' };
  const record = { name: 'Shared source', employee_id: 'root-agent', enabled: false, deleted: false,
    source, excludes: ['node_modules'], id: GROUP, updated_at: '2026-11-05T00:00:00Z',
    retained_future_field: { history: ['original-event'], nested: { untouched: true } } };
  const key = accountFolderKey('owner:with/slash', GROUP), value = JSON.stringify(record, null, 2);
  const scope = { account_id: 'fixture-account', namespace_id: 'fixture-existing-namespace', environment: 'fixture' };
  const fixture = {
    record, exported: { kind: 'aglit-account-folder-registry-export-v1', binding: 'USER_TUNNELS', scope, records: [{ key, value }] },
    mapping: { kind: 'aglit-account-folder-registry-employee-mapping-v1', naming_revision: 'b'.repeat(40), scope,
      migrations: [{ key, owner_user_id: 'owner:with/slash', group_id: GROUP, expected_sha256: sha256(value),
        from_employee_id: 'root-agent', expected_source: structuredClone(source), to_employee_id: EMPLOYEE, to_source_employee_id: SOURCE_EMPLOYEE }] }
  };
  fixture.mapping.migrations[0].to_team_id = 'actual-owned-team';
  fixture.mapping.migrations[0].expected_group_team_id = null;
  const registry = JSON.stringify({ teams: [{ team_id: 'actual-owned-team', device_ids: ['original-device'] }],
    devices: [{ device_id: 'original-device', identity_fingerprint: 'a'.repeat(64) }] });
  fixture.mapping.team_review = {
    kind: 'aglit-account-folder-owned-team-review-v1', scope,
    catalogs: [{ owner_user_id: 'owner:with/slash', registry_value: registry, registry_sha256: sha256(registry) }],
    workspace_team_mappings: [{ owner_user_id: 'owner:with/slash', workspace_id: 'original-workspace', team_id: 'actual-owned-team' }]
  };
  return fixture;
}
test('external distinct UUIDs preserve original source/folder/group/history and old bytes', () => {
  const f = fixture(), before = JSON.stringify(f), plan = createWriteSet(f.exported, f.mapping), write = plan.writes[0];
  const next = JSON.parse(write.value);
  assert.equal(next.employee_id, EMPLOYEE);
  assert.equal(next.source.employee_id, SOURCE_EMPLOYEE);
  assert.equal(next.team_id, 'actual-owned-team');
  assert.equal(Object.hasOwn(next.source, 'workspace_id'), false);
  delete next.team_id;
  next.source.workspace_id = 'original-workspace';
  delete next.source.employee_id;
  next.source.agent_id = 'root-agent';
  next.employee_id = 'root-agent';
  assert.deepEqual(next, f.record);
  assert.equal(write.original_value, f.exported.records[0].value);
  assert.equal(JSON.stringify(f), before);
  assert.equal(plan.live_apply_supported, false);
  assert.equal(write.expected_sha256, sha256(write.original_value));
});
test('wrong account/key/hash/scope/source or absent UUID mapping fails closed', () => {
  for (const change of [
    f => f.mapping.migrations[0].key += '-wrong',
    f => f.mapping.migrations[0].expected_sha256 = '0'.repeat(64),
    f => f.mapping = { ...f.mapping, scope: { ...f.mapping.scope, namespace_id: 'other' } },
    f => f.mapping.migrations[0].expected_source.identity_fingerprint = 'c'.repeat(64),
    f => f.mapping.migrations[0].to_employee_id = 'root-agent',
    f => delete f.mapping.naming_revision,
    f => f.mapping.migrations.push(structuredClone(f.mapping.migrations[0]))
  ]) {
    const f = fixture(); change(f);
    assert.throws(() => createWriteSet(f.exported, f.mapping));
  }
});
test('dual legacy and clean source fields are rejected instead of guessed', () => {
  const f = fixture();
  f.record.source.employee_id = EMPLOYEE;
  const raw = JSON.stringify(f.record);
  f.exported.records[0].value = raw;
  f.mapping.migrations[0].expected_sha256 = sha256(raw);
  f.mapping.migrations[0].expected_source = structuredClone(f.record.source);
  assert.throws(() => createWriteSet(f.exported, f.mapping), /Ambiguous/);
});
test('already-migrated readback requires explicit reviewed after hash and full source identity', () => {
  const f = fixture(), first = createWriteSet(f.exported, f.mapping).writes[0];
  f.mapping.migrations[0].expected_after_sha256 = first.value_sha256;
  f.exported.records[0].value = first.value;
  assert.equal(createWriteSet(f.exported, f.mapping).writes[0].state, 'already-migrated');
  f.mapping.migrations[0].expected_source.folder_id = 'different-folder';
  assert.throws(() => createWriteSet(f.exported, f.mapping), /source identity/);
});
test('CLI emits private repeatable backups/write-set, rejects overwrite drift and any live apply', t => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'aglit-registry-offline-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.chmodSync(root, 0o700);
  const f = fixture(), input = path.join(root, 'export.json'), mapping = path.join(root, 'mapping.json'), output = path.join(root, 'review');
  fs.writeFileSync(input, JSON.stringify(f.exported));
  fs.writeFileSync(mapping, JSON.stringify(f.mapping));
  const cli = path.join(__dirname, 'migrate-account-folder-registry-employee-ids.cjs');
  const args = ['--export', input, '--mapping', mapping, '--output-dir', output];
  const run = extra => spawnSync(process.execPath, [cli, ...args, ...extra], { encoding: 'utf8', timeout: 5000 });
  assert.equal(run([]).status, 0);
  const evidence = fs.readFileSync(path.join(output, 'write-set.json'));
  assert.equal(run([]).status, 0);
  assert.deepEqual(fs.readFileSync(path.join(output, 'write-set.json')), evidence);
  assert.deepEqual(fs.readFileSync(path.join(output, 'original-export.json')), fs.readFileSync(input));
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(output, 'original-export.json')).mode & 0o077, 0);
  assert.notEqual(run(['--apply']).status, 0);
  fs.writeFileSync(path.join(output, 'original-export.json'), 'unexpected');
  assert.notEqual(run([]).status, 0);
});
test('output symlink is rejected without touching its target', t => {
  if (process.platform === 'win32') return t.skip('Mac operator path');
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'aglit-registry-link-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.chmodSync(root, 0o700);
  const f = fixture(), input = path.join(root, 'export.json'), mapping = path.join(root, 'mapping.json'), target = path.join(root, 'target'), link = path.join(root, 'link');
  fs.mkdirSync(target, { mode: 0o700 }); fs.symlinkSync(target, link);
  fs.writeFileSync(input, JSON.stringify(f.exported)); fs.writeFileSync(mapping, JSON.stringify(f.mapping));
  const child = spawnSync(process.execPath, [path.join(__dirname, 'migrate-account-folder-registry-employee-ids.cjs'), '--export', input, '--mapping', mapping, '--output-dir', link], { encoding: 'utf8' });
  assert.notEqual(child.status, 0);
  assert.deepEqual(fs.readdirSync(target), []);
});

test('CLI rejects relative paths, hardlinked inputs and unverified Windows custody before evidence writes', t => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'aglit-registry-custody-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.chmodSync(root, 0o700);
  const f = fixture(), input = path.join(root, 'export.json'), mapping = path.join(root, 'mapping.json'), output = path.join(root, 'review');
  fs.writeFileSync(input, JSON.stringify(f.exported)); fs.writeFileSync(mapping, JSON.stringify(f.mapping));
  const cli = path.join(__dirname, 'migrate-account-folder-registry-employee-ids.cjs');
  let r = spawnSync(process.execPath, [cli, '--export', 'relative.json', '--mapping', mapping, '--output-dir', output], { encoding: 'utf8' });
  assert.notEqual(r.status, 0); assert.equal(fs.existsSync(output), false);
  const linked = path.join(root, 'linked.json'); fs.linkSync(input, linked);
  r = spawnSync(process.execPath, [cli, '--export', linked, '--mapping', mapping, '--output-dir', output], { encoding: 'utf8' });
  assert.notEqual(r.status, 0); assert.equal(fs.existsSync(output), false);
  const holder = { exports: {} };
  new Function('require', 'module', 'process', '__dirname', fs.readFileSync(cli, 'utf8').replace(/^#!.*\n/, ''))(require, holder, { platform: 'win32' }, __dirname);
  assert.throws(() => holder.exports.main(['--export', input, '--mapping', mapping, '--output-dir', output]), /Windows private output custody/);
  assert.equal(fs.existsSync(output), false);
});

test('legacy workspace removal requires unique reviewed actual owned-team/source membership and original group preimage', () => {
  for (const change of [
    f => delete f.mapping.team_review,
    f => f.mapping.migrations[0].to_team_id = 'original-workspace',
    f => f.mapping.team_review.workspace_team_mappings.push({ ...f.mapping.team_review.workspace_team_mappings[0] }),
    f => f.mapping.team_review.workspace_team_mappings[0].team_id = 'other-team',
    f => f.mapping.team_review.catalogs[0].owner_user_id = 'different-owner',
    f => f.mapping.team_review.catalogs.push({ ...f.mapping.team_review.catalogs[0] }),
    f => f.mapping.team_review.catalogs[0].registry_sha256 = '0'.repeat(64),
    f => f.mapping.migrations[0].expected_group_team_id = 'different-original-team',
    f => {
      const c = f.mapping.team_review.catalogs[0], r = JSON.parse(c.registry_value);
      r.teams[0].device_ids = ['another-device'];
      c.registry_value = JSON.stringify(r); c.registry_sha256 = sha256(c.registry_value);
    },
    f => {
      const c = f.mapping.team_review.catalogs[0], r = JSON.parse(c.registry_value);
      r.devices[0].identity_fingerprint = 'd'.repeat(64);
      c.registry_value = JSON.stringify(r); c.registry_sha256 = sha256(c.registry_value);
    }
  ]) {
    const f = fixture(); change(f);
    assert.throws(() => createWriteSet(f.exported, f.mapping));
  }
});
test('personal records without legacy workspace remain personal; team-null and mismatched migrated team are rejected', () => {
  const f = fixture();
  delete f.record.source.workspace_id;
  f.mapping.migrations[0].expected_source = structuredClone(f.record.source);
  delete f.mapping.migrations[0].to_team_id;
  delete f.mapping.migrations[0].expected_group_team_id;
  delete f.mapping.team_review;
  const raw = JSON.stringify(f.record);
  f.exported.records[0].value = raw; f.mapping.migrations[0].expected_sha256 = sha256(raw);
  const next = JSON.parse(createWriteSet(f.exported, f.mapping).writes[0].value);
  assert.equal(Object.hasOwn(next, 'team_id'), false);
  const team = fixture();
  team.mapping.migrations[0].to_team_id = null;
  assert.throws(() => createWriteSet(team.exported, team.mapping));
  const migrated = fixture(), write = createWriteSet(migrated.exported, migrated.mapping).writes[0];
  const bad = JSON.parse(write.value); bad.team_id = 'wrong-team';
  const badRaw = JSON.stringify(bad);
  migrated.exported.records[0].value = badRaw;
  migrated.mapping.migrations[0].expected_after_sha256 = sha256(badRaw);
  assert.throws(() => createWriteSet(migrated.exported, migrated.mapping), /team identity/);
});
