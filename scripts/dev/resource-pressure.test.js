const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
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
