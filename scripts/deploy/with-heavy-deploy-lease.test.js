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

async function waitForLease(root, family) {
  const leaseDir = path.join(root, '.deploy-locks', `${family}.lease`);
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && !fs.existsSync(leaseDir)) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.ok(fs.existsSync(leaseDir), `${family} lease was not acquired`);
}

test('runs build descendants below interactive process priority', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-heavy-priority-'));
  const probe = path.join(root, 'priority.cjs');
  fs.writeFileSync(probe, `
    const os = require('node:os');
    if (os.getPriority() < os.constants.priority.PRIORITY_BELOW_NORMAL) process.exit(9);
    if (process.env.GOMAXPROCS !== '1') process.exit(10);
    if (process.env.RAYON_NUM_THREADS !== '1') process.exit(11);
    if (process.env.UV_THREADPOOL_SIZE !== '1') process.exit(12);
    console.log('build-priority-verified');
  `);
  try {
    const result = await run(['--label', 'desktop-managed', '--', process.execPath, probe], {
      AGLIT_DEPLOY_WORK_DIR: root,
      AGLIT_CPU_IDLE_PERCENT_OVERRIDE: '50',
    });
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /build-priority-verified/);
    assert.ok(!fs.existsSync(path.join(root, '.deploy-locks', 'build.lease')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('limits a managed build to one worker when the VM has no idle CPU', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-heavy-cpu-'));
  const result = await run(
    [
      '--label',
      'desktop-managed',
      '--',
      process.execPath,
      '-e',
      'if(process.env.GOMAXPROCS!=="1"||process.env.RAYON_NUM_THREADS!=="1")process.exit(9)',
    ],
    { AGLIT_DEPLOY_WORK_DIR: root, AGLIT_CPU_IDLE_PERCENT_OVERRIDE: '0' }
  );
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /CPU idle 0%; build worker cap 1/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('queues a second heavy deployment until the first releases its lease', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-heavy-lease-'));
  const env = {
    AGLIT_DEPLOY_WORK_DIR: root,
    AGLIT_HEAVY_DEPLOY_POLL_MS: '25',
    AGLIT_HEAVY_DEPLOY_HEARTBEAT_MS: '50',
  };
  const first = run(
    ['--label', 'desktop-managed', '--', process.execPath, '-e', 'setTimeout(() => {}, 2000)'],
    env
  );
  await waitForLease(root, 'build');
  const startedAt = Date.now();
  const second = run(
    ['--label', 'desktop-managed-fast', '--', process.execPath, '-e', 'process.exit(0)'],
    env
  );
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.equal(firstResult.code, 0, firstResult.output);
  assert.equal(secondResult.code, 0, secondResult.output);
  assert.match(secondResult.output, /queued behind desktop-managed/);
  assert.ok(Date.now() - startedAt >= 150, 'second deployment should wait for the first');
  fs.rmSync(root, { recursive: true, force: true });
});

for (const firstLabel of ['desktop-managed-fast', 'public-api-production']) {
  test(`iPhone build waits until ${firstLabel} finishes`, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-heavy-cross-build-'));
    const env = { AGLIT_DEPLOY_WORK_DIR: root, AGLIT_HEAVY_DEPLOY_POLL_MS: '25' };
    const marker = path.join(root, 'finished');
    const first = run(['--label', firstLabel, '--', process.execPath, '-e',
      `setTimeout(()=>require('fs').writeFileSync(${JSON.stringify(marker)},'done'),500)`], env);
    await waitForLease(root, 'build');
    const second = run(['--label', 'ios-review', '--', process.execPath, '-e',
      `if(!require('fs').existsSync(${JSON.stringify(marker)}))process.exit(9)`], env);
    const [firstResult, secondResult] = await Promise.all([first, second]);
    assert.equal(firstResult.code, 0, firstResult.output);
    assert.equal(secondResult.code, 0, secondResult.output);
    assert.match(secondResult.output, /queued behind/);
    fs.rmSync(root, { recursive: true, force: true });
  });
}

test('queues a second Public API deploy behind another Public API lease', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-heavy-lease-'));
  const env = {
    AGLIT_DEPLOY_WORK_DIR: root,
    AGLIT_HEAVY_DEPLOY_POLL_MS: '25',
    AGLIT_HEAVY_DEPLOY_HEARTBEAT_MS: '50',
  };
  const first = run(
    ['--label', 'public-api-production', '--', process.execPath, '-e', 'setTimeout(() => {}, 2000)'],
    env
  );
  await waitForLease(root, 'build');
  const second = run(
    ['--label', 'public-api-staging', '--', process.execPath, '-e', 'process.exit(0)'],
    env
  );
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.equal(firstResult.code, 0, firstResult.output);
  assert.equal(secondResult.code, 0, secondResult.output);
  assert.match(secondResult.output, /queued behind public-api-production/);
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
    `setTimeout(()=>{},1500);`,
  ].join('');
  const first = run(
    ['--label', 'ios-review', '--', process.execPath, '-e', releaseScript],
    env
  );
  let firstDone = false;
  void first.then(() => {
    firstDone = true;
  });
  const leaseDir = path.join(root, '.deploy-locks', 'build.lease');
  const releaseDeadline = Date.now() + 5000;
  while (Date.now() < releaseDeadline && !fs.existsSync(leaseDir)) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  while (Date.now() < releaseDeadline && fs.existsSync(leaseDir)) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(fs.existsSync(leaseDir), false, 'child should request early lease release');
  assert.equal(firstDone, false, 'external polling child should still be running');
  const startedAt = Date.now();
  const second = run(['--label', 'ios-followup', '--', process.execPath, '-e', 'process.exit(0)'], env);
  const secondResult = await second;
  const secondElapsedMs = Date.now() - startedAt;
  const firstResult = await first;

  assert.equal(firstResult.code, 0, firstResult.output);
  assert.equal(secondResult.code, 0, secondResult.output);
  assert.match(firstResult.output, /requested release after local heavy work/);
  assert.ok(
    secondElapsedMs < 3000,
    `second deployment should not wait for external polling (elapsed ${secondElapsedMs}ms)`
  );
  fs.rmSync(root, { recursive: true, force: true });
});

test('recovers a lease owned by a dead process', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-heavy-lease-'));
  const leaseDir = path.join(root, '.deploy-locks', 'build.lease');
  fs.mkdirSync(leaseDir, { recursive: true });
  fs.writeFileSync(
    path.join(leaseDir, 'owner.json'),
    JSON.stringify({ pid: 2147483647, label: 'desktop-managed', startedAt: new Date().toISOString() })
  );
  const result = await run(
    ['--label', 'desktop-managed-fast', '--', process.execPath, '-e', 'process.exit(0)'],
    { AGLIT_DEPLOY_WORK_DIR: root, AGLIT_HEAVY_DEPLOY_POLL_MS: '25' }
  );
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /Removing stale desktop-managed lease/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('allows a descendant deployment to reuse its ancestor lease', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-heavy-lease-'));
  const nestedScript = [
    `const {spawnSync}=require('node:child_process');`,
    `const result=spawnSync(process.execPath,[${JSON.stringify(wrapper)},'--label','desktop-managed-fast','--',process.execPath,'-e','process.exit(0)'],{env:process.env,encoding:'utf8'});`,
    `process.stdout.write((result.stdout||'')+(result.stderr||''));`,
    `process.exit(result.status ?? 1);`,
  ].join('');
  const result = await run(['--label', 'desktop-managed', '--', process.execPath, '-e', nestedScript], {
    AGLIT_DEPLOY_WORK_DIR: root,
    AGLIT_HEAVY_DEPLOY_POLL_MS: '25',
  });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /Reusing ancestor desktop-managed lease for desktop-managed-fast/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('recovers an abandoned lease without an owner record', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-heavy-abandoned-'));
  const dir = path.join(root, '.deploy-locks', 'build.lease');
  fs.mkdirSync(dir, { recursive: true });
  const past = new Date(Date.now() - 10000);
  fs.utimesSync(dir, past, past);
  const result = await run(['--label', 'ios-review', '--', process.execPath, '-e', 'process.exit(0)'],
    { AGLIT_DEPLOY_WORK_DIR: root, AGLIT_HEAVY_DEPLOY_POLL_MS: '25' });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /Removing abandoned initializing lease/);
  fs.rmSync(root, { recursive: true, force: true });
});
