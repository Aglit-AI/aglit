#!/usr/bin/env node
'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { parseMacVmStat, parseMacSwapUsage } = require('./resource-pressure');
const execute = promisify(execFile);
const command = '/usr/bin/vm_stat && /usr/sbin/sysctl hw.memsize vm.swapusage kern.memorystatus_vm_pressure_level';

function parseSnapshot(output, observedAtMs, sampleDurationMs = 0) {
  const pageSize = Number(output.match(/page size of\s+(\d+)\s+bytes/i)?.[1]);
  const totalBytes = Number(output.match(/^hw\.memsize:\s*(\d+)$/m)?.[1]);
  const memoryPressureLevel = Number(output.match(/^kern\.memorystatus_vm_pressure_level:\s*(\d+)$/m)?.[1]);
  const counters = {};
  for (const name of ['Swapins', 'Swapouts', 'Pageouts']) {
    const value = Number(output.match(new RegExp(`^${name}:\\s*(\\d+)\\.?$`, 'm'))?.[1]);
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Missing or invalid ${name} counter`);
    counters[name] = value;
  }
  if (!Number.isSafeInteger(pageSize) || pageSize <= 0 || !Number.isSafeInteger(totalBytes)
      || totalBytes <= 0 || !Number.isSafeInteger(memoryPressureLevel)
      || !/vm\.swapusage:.*used\s*=/.test(output)) {
    throw new Error('Incomplete macOS memory snapshot');
  }
  return {
    observedAtMs, sampleDurationMs, pageSize, counters,
    ...parseMacVmStat(output, totalBytes), ...parseMacSwapUsage(output), memoryPressureLevel,
  };
}

function summarizePair(before, after) {
  const intervalSeconds = (after.observedAtMs - before.observedAtMs) / 1000;
  if (!(intervalSeconds > 0)) throw new Error('Memory sample interval must be positive');
  const countersReset = before.pageSize !== after.pageSize ||
    Object.keys(before.counters).some(key => after.counters[key] < before.counters[key]);
  return {
    intervalSeconds, before, after, countersReset,
    ratesBytesPerSecond: countersReset ? null : Object.fromEntries(
      Object.keys(before.counters).map(key => [key,
        (after.counters[key] - before.counters[key]) * after.pageSize / intervalSeconds]),
    ),
  };
}

async function snapshot(host) {
  const startedAt = Date.now();
  const argv = host
    ? ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=5',
      '-o', 'ServerAliveCountMax=2', host, command]
    : ['-c', command];
  let stdout;
  try {
    ({ stdout } = await execute(host ? 'ssh' : '/bin/sh', argv, {
      encoding: 'utf8', timeout: 15_000, maxBuffer: 64 * 1024,
    }));
  } catch {
    throw new Error(`Unable to read ${host ? 'physical-host' : 'local-guest'} memory metrics`);
  }
  return parseSnapshot(stdout, Date.now(), Date.now() - startedAt);
}

async function main(argv) {
  if (argv.length === 1 && ['--help', '-h'].includes(argv[0])) {
    console.log('Usage: node scripts/dev/sample-host-guest-memory.js --host user@physical-host [--interval-ms 15000]');
    return;
  }
  let host, intervalMs = 15_000, intervalSpecified = false;
  for (let index = 0; index < argv.length; index += 2) {
    const value = argv[index + 1];
    if (argv[index] === '--host' && host === undefined) host = value;
    else if (argv[index] === '--interval-ms' && !intervalSpecified && /^\d+$/.test(value || '')) {
      intervalMs = Number(value); intervalSpecified = true;
    }
    else throw new Error('Unknown, duplicate or missing memory sampler argument');
  }
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*@[A-Za-z0-9][A-Za-z0-9.-]*$/.test(host || '')) {
    throw new Error('--host must be user@hostname');
  }
  if (process.platform !== 'darwin') throw new Error('This sampler requires a macOS guest and physical host');
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1000 || intervalMs > 60_000) {
    throw new Error('--interval-ms must be between 1000 and 60000');
  }
  const before = { host: await snapshot(host), guest: await snapshot() };
  await new Promise(resolve => setTimeout(resolve, intervalMs));
  const after = { host: await snapshot(host), guest: await snapshot() };
  console.log(JSON.stringify({
    schemaVersion: 1, physicalHost: host,
    host: summarizePair(before.host, after.host), guest: summarizePair(before.guest, after.guest),
  }));
}

module.exports = { parseSnapshot, summarizePair };
if (require.main === module) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
