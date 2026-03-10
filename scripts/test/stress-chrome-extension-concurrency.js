#!/usr/bin/env node
/* eslint-disable no-console */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const DEFAULT_TIMEOUT_MS = 20_000;
const CANDIDATE_PORTS = [
  ...Array.from({ length: 5 }, (_, i) => 49300 + i), // dev
  ...Array.from({ length: 6 }, (_, i) => 49305 + i), // prod
  ...Array.from({ length: 4 }, (_, i) => 49311 + i), // smoke-release
  ...Array.from({ length: 5 }, (_, i) => 49315 + i), // smoke-canary
];

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function requestJson(port, payload, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return new Promise(resolve => {
    const started = Date.now();
    const body = JSON.stringify(payload);
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: '/',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
        timeout: timeoutMs,
      },
      res => {
        let text = '';
        res.on('data', chunk => {
          text += chunk.toString();
        });
        res.on('end', () => {
          const durationMs = Date.now() - started;
          let parsed = null;
          try {
            parsed = JSON.parse(text);
          } catch {
            resolve({
              ok: false,
              durationMs,
              statusCode: res.statusCode || 0,
              error: `invalid_json_response:${text.slice(0, 200)}`,
              raw: text,
            });
            return;
          }
          resolve({
            ok: Boolean(parsed && parsed.ok === true),
            durationMs,
            statusCode: res.statusCode || 0,
            parsed,
            error: parsed && parsed.ok === true ? undefined : parsed?.error || 'request_failed',
          });
        });
      }
    );

    req.on('error', error => {
      resolve({
        ok: false,
        durationMs: Date.now() - started,
        statusCode: 0,
        error: error?.message || 'request_error',
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error('request_timeout'));
    });

    req.write(body);
    req.end();
  });
}

async function findNativeHostPort() {
  const userDataCandidates = [
    path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI (Dev)'),
    path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI'),
  ];
  const portFileCandidates = userDataCandidates.map(candidate =>
    path.join(candidate, 'logs', 'chrome-native-host.port')
  );

  for (const portFile of portFileCandidates) {
    try {
      if (!fs.existsSync(portFile)) continue;
      const value = fs.readFileSync(portFile, 'utf8').trim();
      const port = Number.parseInt(value, 10);
      if (!Number.isFinite(port)) continue;
      const ping = await requestJson(port, { type: 'ping' }, 3000);
      if (ping.ok && ping.parsed?.message === 'pong') {
        return { port, source: `port_file:${portFile}` };
      }
    } catch {
      // Continue probing.
    }
  }

  for (const port of CANDIDATE_PORTS) {
    const ping = await requestJson(port, { type: 'ping' }, 1500);
    if (ping.ok && ping.parsed?.message === 'pong') {
      return { port, source: 'port_scan' };
    }
  }

  return null;
}

async function runBatch({ name, total, concurrency, makePayload, port, timeoutMs }) {
  const durations = [];
  const errors = new Map();
  let success = 0;
  let failure = 0;
  let sent = 0;

  async function worker() {
    for (;;) {
      const idx = sent;
      sent += 1;
      if (idx >= total) {
        return;
      }
      const payload = makePayload(idx);
      const result = await requestJson(port, payload, timeoutMs);
      durations.push(result.durationMs);
      if (result.ok) {
        success += 1;
      } else {
        failure += 1;
        const key = result.error || 'unknown_error';
        errors.set(key, (errors.get(key) || 0) + 1);
      }
    }
  }

  const workers = Array.from({ length: Math.max(1, concurrency) }, () => worker());
  const startedAt = Date.now();
  await Promise.all(workers);
  const elapsedMs = Date.now() - startedAt;

  return {
    name,
    total,
    concurrency,
    elapsedMs,
    throughputRps: total > 0 ? Number(((total / elapsedMs) * 1000).toFixed(2)) : 0,
    success,
    failure,
    successRate: total > 0 ? Number(((success / total) * 100).toFixed(2)) : 0,
    latency: {
      minMs: durations.length ? Math.min(...durations) : 0,
      p50Ms: percentile(durations, 50),
      p95Ms: percentile(durations, 95),
      maxMs: durations.length ? Math.max(...durations) : 0,
    },
    topErrors: Array.from(errors.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([error, count]) => ({ error, count })),
  };
}

async function closeTabs(port, tabIds, concurrency = 8) {
  const queue = [...new Set(tabIds)].filter(tabId => Number.isInteger(tabId));
  let cursor = 0;
  let closed = 0;
  let failed = 0;

  async function worker() {
    for (;;) {
      const idx = cursor;
      cursor += 1;
      if (idx >= queue.length) return;
      const tabId = queue[idx];
      const result = await requestJson(port, { type: 'closeTab', tabId }, 12_000);
      if (result.ok) closed += 1;
      else failed += 1;
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return { attempted: queue.length, closed, failed };
}

async function main() {
  const skipCleanup =
    process.argv.includes('--skip-cleanup') || process.env.STRESS_SKIP_CLEANUP === '1';
  const discovered = await findNativeHostPort();
  if (!discovered) {
    console.error(
      JSON.stringify({
        ok: false,
        error: 'native_host_unavailable',
        message: 'Could not find a responsive native host port.',
      })
    );
    process.exit(1);
  }

  const port = discovered.port;
  const runId = `stress-${Date.now()}`;
  const createdTabIds = [];
  const summary = {
    ok: true,
    runId,
    port,
    source: discovered.source,
    phases: [],
    cleanup: null,
  };

  const pingBatch = await runBatch({
    name: 'ping',
    total: 300,
    concurrency: 50,
    port,
    timeoutMs: 8_000,
    makePayload: () => ({ type: 'ping' }),
  });
  summary.phases.push(pingBatch);

  const listTabsBatch = await runBatch({
    name: 'listTabs',
    total: 160,
    concurrency: 30,
    port,
    timeoutMs: 10_000,
    makePayload: () => ({ type: 'listTabs' }),
  });
  summary.phases.push(listTabsBatch);

  const openWorkers = 12;
  const openTotal = 48;
  const openResults = [];
  let openCursor = 0;
  async function openWorker() {
    for (;;) {
      const idx = openCursor;
      openCursor += 1;
      if (idx >= openTotal) return;
      const result = await requestJson(
        port,
        {
          type: 'openTab',
          url: `about:blank#${runId}-${idx}`,
          active: false,
          waitForLoad: true,
          timeoutMs: 12_000,
        },
        18_000
      );
      openResults.push(result);
      if (result.ok && Number.isInteger(result.parsed?.tabId)) {
        createdTabIds.push(result.parsed.tabId);
      }
    }
  }
  const openStart = Date.now();
  await Promise.all(Array.from({ length: openWorkers }, () => openWorker()));
  const openDurations = openResults.map(r => r.durationMs);
  const openErrors = new Map();
  for (const result of openResults) {
    if (!result.ok) {
      const key = result.error || 'unknown_error';
      openErrors.set(key, (openErrors.get(key) || 0) + 1);
    }
  }
  summary.phases.push({
    name: 'openTab',
    total: openTotal,
    concurrency: openWorkers,
    elapsedMs: Date.now() - openStart,
    throughputRps: Number(((openTotal / Math.max(1, Date.now() - openStart)) * 1000).toFixed(2)),
    success: openResults.filter(r => r.ok).length,
    failure: openResults.filter(r => !r.ok).length,
    successRate: Number(
      ((openResults.filter(r => r.ok).length / Math.max(1, openTotal)) * 100).toFixed(2)
    ),
    latency: {
      minMs: openDurations.length ? Math.min(...openDurations) : 0,
      p50Ms: percentile(openDurations, 50),
      p95Ms: percentile(openDurations, 95),
      maxMs: openDurations.length ? Math.max(...openDurations) : 0,
    },
    topErrors: Array.from(openErrors.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([error, count]) => ({ error, count })),
    createdTabs: createdTabIds.length,
  });

  const targetTabs = createdTabIds.slice(0, 24);
  if (targetTabs.length > 0) {
    const navigateBatch = await runBatch({
      name: 'navigateTab',
      total: targetTabs.length,
      concurrency: 12,
      port,
      timeoutMs: 18_000,
      makePayload: idx => ({
        type: 'navigateTab',
        tabId: targetTabs[idx],
        url: `https://example.com/?nav=${runId}-${idx}`,
        timeoutMs: 12_000,
        waitForLoad: true,
      }),
    });
    summary.phases.push(navigateBatch);

    const scriptBatch = await runBatch({
      name: 'executeScript',
      total: targetTabs.length,
      concurrency: 12,
      port,
      timeoutMs: 18_000,
      makePayload: idx => ({
        type: 'executeScript',
        tabId: targetTabs[idx],
        code: `"stress-ok-${idx}"`,
        timeoutMs: 10_000,
      }),
    });
    summary.phases.push(scriptBatch);
  }

  if (skipCleanup) {
    summary.cleanup = {
      skipped: true,
      reason: 'skip-cleanup flag set',
      attempted: createdTabIds.length,
    };
  } else {
    summary.cleanup = await closeTabs(port, createdTabIds, 10);
  }
  console.log(JSON.stringify(summary, null, 2));
}

main().catch(error => {
  console.error(
    JSON.stringify({
      ok: false,
      error: error?.message || String(error),
    })
  );
  process.exit(1);
});
