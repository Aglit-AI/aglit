const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const test = require('node:test');
const { managedDeviceKvSyncArgs } = require('./deploy');
const root = path.resolve(__dirname, '../../..');
const script = path.join(
  root,
  'packages/public-api/scripts/sync-model-company-allowlist-to-kv.mjs'
);
const registry = JSON.parse(
  fs.readFileSync(path.join(root, 'packages/public-api/src/worker/managed-device-registry.json'))
);
const deviceId = '6274c588cc041450';

test('both KV helpers receive the exact device selector; full rollout keeps its defaults', () => {
  for (const name of [
    'sync-managed-device-registry-to-kv.mjs',
    'sync-model-company-allowlist-to-kv.mjs',
  ]) {
    const prefix = ['pnpm', '--filter', '@aglit-ai/public-api', 'exec', 'node', `scripts/${name}`];
    assert.deepEqual(managedDeviceKvSyncArgs(`scripts/${name}`, { deviceId, isDryRun: true }), [
      ...prefix,
      '--device-id',
      deviceId,
      '--dry-run',
    ]);
    assert.deepEqual(managedDeviceKvSyncArgs(`scripts/${name}`), prefix);
  }
});

test('Agle dry run writes only its company and device, preserving full record values', () => {
  const full = execFileSync(process.execPath, [script, '--dry-run'], { encoding: 'utf8' });
  const scoped = execFileSync(process.execPath, [script, '--dry-run', '--device-id', deviceId], {
    encoding: 'utf8',
  });
  const puts = scoped.split('\n').filter(line => line.startsWith('[dry-run] put'));
  assert.equal(puts.length, 2);
  assert.ok(
    puts.some(line => line.startsWith('[dry-run] put MODEL_COMPANY_ALLOWLIST company:aglit.ai '))
  );
  assert.ok(
    puts.some(line => line.startsWith(`[dry-run] put MODEL_COMPANY_ALLOWLIST device:${deviceId} `))
  );
  for (const line of puts) assert.ok(full.split('\n').includes(line));
  assert.ok(!scoped.includes('[dry-run] delete'));
  assert.ok(!scoped.includes('demo-account:'));
});

test('scoped selection rejects unknown, disabled, and incomplete targets', async () => {
  const { selectDeviceRecords } = await import(pathToFileURL(script).href);
  const device = registry.find(entry => entry.deviceId === deviceId);
  const records = new Map([
    ['company:aglit.ai', { tier: 'business' }],
    [`device:${deviceId}`, { enabled: true }],
    ['company:unrelated', {}],
    ['demo-account:unrelated@example.com', {}],
  ]);
  assert.deepEqual(
    [...selectDeviceRecords(records, registry, deviceId).keys()],
    ['company:aglit.ai', `device:${deviceId}`]
  );
  assert.throws(() => selectDeviceRecords(records, registry, 'missing'));
  assert.throws(() =>
    selectDeviceRecords(records, [{ ...device, rolloutEnabled: false }], deviceId)
  );
  assert.deepEqual(
    [
      ...selectDeviceRecords(
        records,
        [
          {
            ...device,
            remoteAccess: { enabled: false, scopeType: 'user', companyId: 'routing-only' },
            workspaces: [...device.workspaces, { companyId: 'unrelated' }],
          },
        ],
        deviceId
      ).keys(),
    ],
    ['company:aglit.ai', 'company:unrelated', `device:${deviceId}`]
  );
  assert.throws(() => selectDeviceRecords(new Map(), registry, deviceId));
});

test('scoped remote and local sync never list or delete keys', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-kv-scope-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const preload = path.join(dir, 'mock-wrangler.cjs');
  const callsPath = path.join(dir, 'calls.jsonl');
  fs.writeFileSync(
    preload,
    String.raw`
    const fs = require('node:fs');
    require('node:child_process').execFileSync = (command, args) => {
      fs.appendFileSync(process.env.SCOPE_CALLS, JSON.stringify({command, args}) + '\n');
      return '';
    };
    require('node:module').syncBuiltinESMExports();
  `
  );
  for (const extra of [[], ['--local']]) {
    fs.writeFileSync(callsPath, '');
    execFileSync(
      process.execPath,
      ['--require', preload, script, '--device-id', deviceId, ...extra],
      {
        encoding: 'utf8',
        env: { ...process.env, SCOPE_CALLS: callsPath },
      }
    );
    const calls = fs.readFileSync(callsPath, 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(calls.length, 2);
    for (const call of calls) {
      const command = call.args.join(' ');
      assert.ok(command.includes("'key' 'put'"));
      assert.ok(command.includes("'company:aglit.ai'") || command.includes(`'device:${deviceId}'`));
      assert.ok(!command.includes("'list'") && !command.includes("'delete'"));
      assert.ok(!command.includes('demo-account:'));
    }
  }
});

test('registry selector dry run proposes only Agle metadata and no subdomain or stale-key writes', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-registry-scope-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const preload = path.join(dir, 'mock-network.cjs');
  fs.writeFileSync(
    preload,
    String.raw`
    require('node:child_process').execFileSync = (cmd, args) => args.join(' ').includes('USER_TUNNELS') ? JSON.stringify({devices: [{deviceId: '6274c588cc041450', deviceName: 'Agle'}]}) : '';
    require('node:module').syncBuiltinESMExports();
    global.fetch = async () => ({ ok: true, json: async () => ({ status: 'ok' }) });
  `
  );
  const registryScript = path.join(
    root,
    'packages/public-api/scripts/sync-managed-device-registry-to-kv.mjs'
  );
  const output = execFileSync(
    process.execPath,
    ['--require', preload, registryScript, '--device-id', deviceId, '--dry-run'],
    { encoding: 'utf8' }
  );
  const puts = output.split('\n').filter(line => line.startsWith('[dry-run] put'));
  const owner = registry.find(entry => entry.deviceId === deviceId).remoteAccess.ownerUserId;
  assert.ok(puts.length > 0);
  for (const line of puts) {
    assert.ok(
      line.includes(deviceId) ||
        line.includes('scope:company:aglit.ai') ||
        line === `[dry-run] put USER_TUNNELS ${owner}`,
      line
    );
  }
  assert.ok(
    puts.some(line => line.includes(`workspace-device:scope:company:aglit.ai:device:${deviceId}`))
  );
  assert.ok(!output.includes('SUBDOMAIN_REGISTRY'));
  assert.ok(!output.includes('workspace-device:index:global:devices'));
  assert.ok(!output.includes('[dry-run] delete'));
  const full = execFileSync(process.execPath, ['--require', preload, registryScript, '--dry-run'], {
    encoding: 'utf8',
  });
  assert.ok(full.includes('workspace-device:index:global:devices'));
  assert.ok(full.includes('SUBDOMAIN_REGISTRY'));
});

test('exact-device registry sync preserves unrelated devices and owner fields in USER_TUNNELS', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-owner-scope-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const preload = path.join(dir, 'mock-owner-kv.cjs');
  const fixturePath = path.join(dir, 'fixture.json');
  const resultPath = path.join(dir, 'owner-put.json');
  const owner = registry.find(entry => entry.deviceId === deviceId).remoteAccess.ownerUserId;
  const unrelated = [
    {
      deviceId: 'other-team-device',
      deviceName: 'Other team',
      companyId: 'other.example',
      enabled: true,
      managedWorkspaces: [{ companyId: 'other.example', workspaceId: 'other-workspace' }],
    },
    {
      deviceId: 'other-owner-device',
      deviceName: 'Other device',
      enabled: false,
      customMetadata: { retain: true },
    },
  ];
  const fixture = {
    userId: owner,
    accountMetadata: { teamIds: ['aglit', 'other-team'] },
    customOwnerField: 'retain',
    devices: [{ deviceId, deviceName: 'Agle', customDeviceField: 'retain' }, ...unrelated],
  };
  fs.writeFileSync(fixturePath, JSON.stringify(fixture));
  fs.writeFileSync(
    preload,
    String.raw`
    const fs = require('node:fs');
    require('node:child_process').execFileSync = (cmd, args) => {
      const command = args.join(' ');
      if (command.includes("'key' 'get'") && command.includes('USER_TUNNELS')) {
        return fs.readFileSync(process.env.OWNER_FIXTURE, 'utf8');
      }
      if (command.includes("'key' 'put'") && command.includes('USER_TUNNELS')) {
        const match = command.match(/'--path' '([^']+)'/);
        if (!match) throw new Error('Expected file-backed owner put');
        fs.writeFileSync(process.env.OWNER_RESULT, fs.readFileSync(match[1], 'utf8'));
      }
      return '';
    };
    require('node:module').syncBuiltinESMExports();
    global.fetch = async () => ({ ok: true, json: async () => ({ status: 'ok' }) });
  `
  );
  execFileSync(
    process.execPath,
    [
      '--require',
      preload,
      path.join(root, 'packages/public-api/scripts/sync-managed-device-registry-to-kv.mjs'),
      '--device-id',
      deviceId,
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, OWNER_FIXTURE: fixturePath, OWNER_RESULT: resultPath },
    }
  );
  const updated = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
  assert.deepEqual(
    updated.devices.filter(device => device.deviceId !== deviceId),
    unrelated
  );
  assert.equal(updated.devices.length, fixture.devices.length);
  assert.equal(updated.devices.filter(device => device.deviceId === deviceId).length, 1);
  assert.equal(
    updated.devices.find(device => device.deviceId === deviceId).customDeviceField,
    'retain'
  );
  assert.deepEqual(updated.accountMetadata, fixture.accountMetadata);
  assert.equal(updated.customOwnerField, fixture.customOwnerField);
  assert.equal(updated.userId, fixture.userId);
});

test('Miki model sync accepts workspace companies independent of tunnel routing', () => {
  const scoped = execFileSync(
    process.execPath,
    [script, '--dry-run', '--device-id', '9ebc83c5d85d7b0e'],
    { encoding: 'utf8' }
  );
  const puts = scoped.split('\n').filter(line => line.startsWith('[dry-run] put'));
  assert.equal(puts.length, 2);
  assert.ok(puts.some(line => line.includes('company:aglit.ai ')));
  assert.ok(puts.some(line => line.includes('device:9ebc83c5d85d7b0e ')));
  assert.ok(!scoped.includes('[dry-run] delete'));
});
