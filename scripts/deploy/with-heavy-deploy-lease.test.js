'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const test = require('node:test');

const wrapper = path.join(__dirname, 'with-heavy-deploy-lease.js');

function run(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [wrapper, ...args], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', value => {
      output += value;
    });
    child.stderr.on('data', value => {
      output += value;
    });
    child.once('error', reject);
    child.once('exit', code => resolve({ code, output }));
  });
}

test('queues a second heavy deployment until the first releases its lease', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-heavy-lease-'));
  const env = {
    AGLIT_DEPLOY_WORK_DIR: root,
    AGLIT_HEAVY_DEPLOY_POLL_MS: '25',
    AGLIT_HEAVY_DEPLOY_HEARTBEAT_MS: '50',
  };
  const first = run(
    ['--label', 'first', '--', process.execPath, '-e', 'setTimeout(() => {}, 250)'],
    env
  );
  await new Promise(resolve => setTimeout(resolve, 75));
  const startedAt = Date.now();
  const second = run(['--label', 'second', '--', process.execPath, '-e', 'process.exit(0)'], env);
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.equal(firstResult.code, 0, firstResult.output);
  assert.equal(secondResult.code, 0, secondResult.output);
  assert.match(secondResult.output, /queued behind first/);
  assert.ok(Date.now() - startedAt >= 150, 'second deployment should wait for the first');
  fs.rmSync(root, { recursive: true, force: true });
});

test('allows a child to release the lease after local heavy work while it keeps polling externally', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-heavy-lease-'));
  const env = {
    AGLIT_DEPLOY_WORK_DIR: root,
    AGLIT_HEAVY_DEPLOY_POLL_MS: '25',
    AGLIT_HEAVY_DEPLOY_HEARTBEAT_MS: '50',
  };
  const releaseScript = [
    `const fs=require('node:fs');`,
    `setTimeout(()=>fs.writeFileSync(process.env.AGLIT_HEAVY_DEPLOY_RELEASE_SIGNAL_PATH,'uploaded'),50);`,
    `setTimeout(()=>{},350);`,
  ].join('');
  const first = run(
    ['--label', 'external-review', '--', process.execPath, '-e', releaseScript],
    env
  );
  let firstDone = false;
  void first.then(() => {
    firstDone = true;
  });
  const leaseDir = path.join(root, '.deploy-locks', 'heavy-deploy.lease');
  const releaseDeadline = Date.now() + 1000;
  while (Date.now() < releaseDeadline && !fs.existsSync(leaseDir)) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  while (Date.now() < releaseDeadline && fs.existsSync(leaseDir)) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(fs.existsSync(leaseDir), false, 'child should request early lease release');
  assert.equal(firstDone, false, 'external polling child should still be running');
  const startedAt = Date.now();
  const second = run(['--label', 'desktop', '--', process.execPath, '-e', 'process.exit(0)'], env);
  const secondResult = await second;
  const secondElapsedMs = Date.now() - startedAt;
  const firstResult = await first;

  assert.equal(firstResult.code, 0, firstResult.output);
  assert.equal(secondResult.code, 0, secondResult.output);
  assert.match(firstResult.output, /requested release after local heavy work/);
  assert.ok(secondElapsedMs < 250, 'second deployment should not wait for external polling');
  fs.rmSync(root, { recursive: true, force: true });
});

test('recovers a lease owned by a dead process', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-heavy-lease-'));
  const leaseDir = path.join(root, '.deploy-locks', 'heavy-deploy.lease');
  fs.mkdirSync(leaseDir, { recursive: true });
  fs.writeFileSync(
    path.join(leaseDir, 'owner.json'),
    JSON.stringify({ pid: 2147483647, label: 'dead', startedAt: new Date().toISOString() })
  );
  const result = await run(
    ['--label', 'replacement', '--', process.execPath, '-e', 'process.exit(0)'],
    { AGLIT_DEPLOY_WORK_DIR: root, AGLIT_HEAVY_DEPLOY_POLL_MS: '25' }
  );
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /Removing stale dead lease/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('allows a descendant deployment to reuse its ancestor lease', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-heavy-lease-'));
  const nestedScript = [
    `const {spawnSync}=require('node:child_process');`,
    `const result=spawnSync(process.execPath,[${JSON.stringify(wrapper)},'--label','nested','--',process.execPath,'-e','process.exit(0)'],{env:process.env,encoding:'utf8'});`,
    `process.stdout.write((result.stdout||'')+(result.stderr||''));`,
    `process.exit(result.status ?? 1);`,
  ].join('');
  const result = await run(['--label', 'parent', '--', process.execPath, '-e', nestedScript], {
    AGLIT_DEPLOY_WORK_DIR: root,
    AGLIT_HEAVY_DEPLOY_POLL_MS: '25',
  });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /Reusing ancestor parent lease for nested/);
  fs.rmSync(root, { recursive: true, force: true });
});
