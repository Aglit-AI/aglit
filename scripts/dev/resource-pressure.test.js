const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');
const test = require('node:test');

const {
  evaluateMemoryPressure,
  parseLinuxMeminfo,
  parseMacSwapUsage,
  parseMacVmStat,
} = require('./resource-pressure');

test('parses Linux available memory and swap usage', () => {
  const sample = parseLinuxMeminfo(`MemTotal:       16384000 kB
MemFree:          512000 kB
MemAvailable:    4096000 kB
SwapTotal:       2097152 kB
SwapFree:         524288 kB`);
  assert.equal(sample.totalBytes, 16_384_000 * 1024);
  assert.equal(sample.availableBytes, 4_096_000 * 1024);
  assert.equal(sample.swapUsedBytes, (2_097_152 - 524_288) * 1024);
});

test('parses macOS reclaimable pages, compressor pages, and swap', () => {
  const memory = parseMacVmStat(`Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               100.
Pages inactive:                           200.
Pages speculative:                         5.
Pages purgeable:                          10.
Pages occupied by compressor:             50.`);
  const swap = parseMacSwapUsage('total = 3072.00M  used = 2582.62M  free = 489.38M');
  assert.equal(memory.availableBytes, 315 * 16384);
  assert.equal(memory.compressedBytes, 50 * 16384);
  assert.equal(swap.swapTotalBytes, 3072 * 1024 ** 2);
  assert.equal(swap.swapUsedBytes, 2582.62 * 1024 ** 2);
});

test('holds the block until memory and swap clear hysteresis', () => {
  const thresholds = {
    minAvailableBytes: 3 * 1024 ** 3,
    minAvailableRatio: 0.2,
    maxSwapRatio: 0.8,
    hysteresisBytes: 512 * 1024 ** 2,
    swapHysteresis: 0.05,
  };
  const totalBytes = 16 * 1024 ** 3;
  const swapTotalBytes = 4 * 1024 ** 3;
  const entered = evaluateMemoryPressure(
    { totalBytes, availableBytes: 2.5 * 1024 ** 3, swapTotalBytes, swapUsedBytes: 3.4 * 1024 ** 3 },
    thresholds,
    false
  );
  assert.equal(entered.blocked, true);
  assert.deepEqual(entered.reasons.sort(), ['available-bytes', 'available-ratio', 'swap-ratio']);

  const stillBlocked = evaluateMemoryPressure(
    {
      totalBytes,
      availableBytes: 3.25 * 1024 ** 3,
      swapTotalBytes,
      swapUsedBytes: 3.1 * 1024 ** 3,
    },
    thresholds,
    true
  );
  assert.equal(stillBlocked.blocked, true);

  const cleared = evaluateMemoryPressure(
    { totalBytes, availableBytes: 4 * 1024 ** 3, swapTotalBytes, swapUsedBytes: 2.8 * 1024 ** 3 },
    thresholds,
    true
  );
  assert.equal(cleared.blocked, false);
});

test('low-resource runner refuses admission before spawning under pressure', () => {
  const runner = path.join(__dirname, 'low-resource-run.js');
  const result = spawnSync(
    process.execPath,
    [runner, '--', process.execPath, '-e', 'process.exit(0)'],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        AGLIT_LOW_RESOURCE_MEMORY_GUARD: '1',
        AGLIT_LOW_RESOURCE_MIN_AVAILABLE_MB: String(1024 * 1024),
        AGLIT_LOW_RESOURCE_MIN_AVAILABLE_RATIO: '1',
        AGLIT_LOW_RESOURCE_MAX_SWAP_RATIO: '0',
      },
      timeout: 5000,
    }
  );
  assert.equal(result.status, 75);
  assert.match(result.stderr, /Refusing to start under memory pressure/);
});

test('low-resource runner serializes finite workloads in one workspace', async t => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-low-resource-lease-'));
  const eventPath = path.join(tempDir, 'events.jsonl');
  const runner = path.join(__dirname, 'low-resource-run.js');
  const workload = label =>
    `const fs=require('node:fs');const p=${JSON.stringify(eventPath)};` +
    `fs.appendFileSync(p,JSON.stringify({label:${JSON.stringify(label)},event:'start',at:Date.now()})+'\\n');` +
    `setTimeout(()=>{fs.appendFileSync(p,JSON.stringify({label:${JSON.stringify(label)},event:'end',at:Date.now()})+'\\n')},250)`;
  const env = {
    ...process.env,
    AGLIT_LOW_RESOURCE_LOCK_ROOT: tempDir,
  };
  const first = spawn(
    process.execPath,
    [runner, '--', process.execPath, '-e', workload('first'), 'test'],
    {
      cwd: path.join(__dirname, '../..'),
      env,
      stdio: 'ignore',
    }
  );
  await new Promise(resolve => setTimeout(resolve, 25));
  const second = spawn(
    process.execPath,
    [runner, '--', process.execPath, '-e', workload('second'), 'test'],
    { cwd: path.join(__dirname, '../..'), env, stdio: 'ignore' }
  );
  t.after(() => {
    for (const child of [first, second]) {
      try {
        process.kill(child.pid, 'SIGKILL');
      } catch {}
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const waitForExit = child =>
    new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', code => (code === 0 ? resolve() : reject(new Error(`exit ${code}`))));
    });
  await Promise.all([waitForExit(first), waitForExit(second)]);

  const events = fs
    .readFileSync(eventPath, 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));
  const at = (label, eventName) =>
    events.find(event => event.label === label && event.event === eventName)?.at;
  const firstStart = at('first', 'start');
  const firstEnd = at('first', 'end');
  const secondStart = at('second', 'start');
  const secondEnd = at('second', 'end');
  assert.ok(firstStart && firstEnd && secondStart && secondEnd, 'workload events were incomplete');
  assert.ok(firstEnd <= secondStart || secondEnd <= firstStart, 'finite workloads overlapped');
});

test('low-resource runner tears down its detached workload when its owner is killed', async t => {
  if (process.platform === 'win32') {
    t.skip('POSIX process-group ownership regression');
    return;
  }
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-low-resource-owner-'));
  const childPidPath = path.join(tempDir, 'child.pid');
  const runner = path.join(__dirname, 'low-resource-run.js');
  const wrapper = spawn(
    process.execPath,
    [
      runner,
      '--',
      process.execPath,
      '-e',
      `require('node:fs').writeFileSync(${JSON.stringify(childPidPath)}, String(process.pid)); setInterval(() => {}, 1000)`,
    ],
    { stdio: 'ignore' }
  );
  t.after(() => {
    try { process.kill(wrapper.pid, 'SIGKILL'); } catch {}
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const deadline = Date.now() + 5_000;
  while (!fs.existsSync(childPidPath) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.equal(fs.existsSync(childPidPath), true, 'owned workload did not start');
  const childPid = Number.parseInt(fs.readFileSync(childPidPath, 'utf8'), 10);
  process.kill(wrapper.pid, 'SIGKILL');

  let childAlive = true;
  const exitDeadline = Date.now() + 7_000;
  while (childAlive && Date.now() < exitDeadline) {
    await new Promise(resolve => setTimeout(resolve, 50));
    try {
      process.kill(childPid, 0);
    } catch {
      childAlive = false;
    }
  }
  assert.equal(childAlive, false, `owned workload ${childPid} survived wrapper death`);
});
