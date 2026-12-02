#!/usr/bin/env node
'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { operationsDbPath, runOperationsDb } = require('../../packages/desktop-app/api/src/services/devices/operations-health-db.cjs');
const exec = promisify(execFile);
const { performance } = require('node:perf_hooks');

const directory = path.dirname(operationsDbPath);
const timeoutMs = 8000;
const probes = [
  { service: 'Console', environment: 'Dev', url: 'https://dev.aglit.ai/tasks', verify: isConsole },
  { service: 'Public API', environment: 'Dev', url: 'https://dev.aglit.ai/health', verify: health('development') },
  { service: 'Console', environment: 'Staging', url: 'https://console.staging.aglit.ai/tasks', verify: isConsole },
  { service: 'Public API', environment: 'Staging', url: 'https://staging.aglit.ai/health', verify: health('staging') },
  { service: 'Hosting · Milly', environment: 'Staging', url: 'https://staging.aglit.ai/__aglit_staging_host', verify: body => body?.status === 'healthy' },
  { service: 'Public API', environment: 'Production', url: 'https://console.aglit.ai/health', verify: health('production') },
  { service: 'Model proxy', environment: 'Production', url: 'https://models.aglit.ai/health', verify: body => body?.ok === true },
];

function isConsole(body) {
  return typeof body === 'string' && /<!doctype html/i.test(body) && /<script\b/i.test(body);
}

function health(environment) {
  return body => body?.status === 'healthy' && body.environment === environment;
}

async function probe({ service, environment, url, verify }) {
  const at = Date.now();
  const start = performance.now();
  const signal = AbortSignal.timeout(timeoutMs);
  let status;
  let outcome;
  let host;
  try {
    const response = await fetch(url, { signal, redirect: 'error', cache: 'no-store' });
    status = response.status;
    if (response.ok) {
      const body = await response.text();
      let payload = body;
      if (verify !== isConsole) {
        try { payload = JSON.parse(body); } catch { payload = null; }
      }
      outcome = verify(payload) ? 'healthy' : 'unhealthy';
      if (service === 'Hosting · Milly' && payload && typeof payload === 'object') {
        host = {
          host: 'Milly', at,
          memory_free_percent: metric(payload.memoryFreePercent),
          swap_used_bytes: megabytes(payload.swapUsedMb),
          api_rss_bytes: megabytes(payload.serverRssMb),
        };
      }
    } else {
      await response.body?.cancel();
      outcome = 'http_error';
    }
  } catch {
    outcome = signal.aborted ? 'timeout' : 'network_error';
  }
  return { event: { id: randomUUID(), category: 'service', operation: service, environment, at,
    duration_ms: Math.round(performance.now() - start), outcome, status }, host };
}

const metric = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
const megabytes = value => metric(value) === undefined ? undefined : Math.round(value * 1024 * 1024);

async function localHost() {
  const at = Date.now();
  const [disk, memory, swap] = await Promise.all([
    fs.statfs(directory).catch(() => undefined),
    exec('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_level'], { timeout: 3000 }).catch(() => undefined),
    exec('/usr/sbin/sysctl', ['-n', 'vm.swapusage'], { timeout: 3000 }).catch(() => undefined),
  ]);
  const swapAmount = swap?.stdout.match(/used = ([\d.]+)M/)?.[1];
  return {
    host: 'Agle', at, load_1m: os.loadavg()[0], free_memory_bytes: os.freemem(), total_memory_bytes: os.totalmem(),
    free_disk_bytes: disk && disk.bavail * disk.bsize, total_disk_bytes: disk && disk.blocks * disk.bsize,
    memory_free_percent: memory ? metric(Number(memory.stdout.trim())) : undefined,
    swap_used_bytes: swapAmount ? megabytes(Number(swapAmount)) : undefined,
  };
}

async function main() {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  runOperationsDb(operationsDbPath, 'initialize');
  await fs.chmod(operationsDbPath, 0o600);
  const [samples, host] = await Promise.all([Promise.all(probes.map(probe)), localHost()]);
  runOperationsDb(operationsDbPath, 'write', {
    events: samples.map(sample => sample.event),
    hosts: [host, ...samples.flatMap(sample => sample.host ? [sample.host] : [])],
    pruneBefore: Date.now() - 7 * 86_400_000,
  });
}

main().catch(error => {
  console.error('OpEx recorder could not save observations:', error.code ?? error.name);
  process.exitCode = 1;
});
