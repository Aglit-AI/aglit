#!/usr/bin/env node
'use strict';

const { open } = require('node:fs/promises');
const { parseArgs } = require('node:util');
const { marker, parseKvUsage } = require('../../packages/server/src/kv-usage.cjs');
const { saveCostReport } = require('./cloudflare-cost-history.cjs');

// Workers KV Paid plan, USD per million operations, before shared allowances.
const rates = { read: 0.50, write: 5, list: 5, delete: 5 };
const maxBytes = 16 * 1024 * 1024;

async function main() {
  const { values } = parseArgs({ options: {
    log: { type: 'string' }, start: { type: 'string' }, end: { type: 'string' },
    save: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('Usage: node scripts/dev/open-orange-cost.cjs --log WORKER_STDOUT --start UTC_ISO --end UTC_ISO [--save]');
    return;
  }
  const start = Date.parse(values.start), end = Date.parse(values.end);
  if (!values.log || !values.start?.endsWith('Z') || !values.end?.endsWith('Z') ||
      !(start < end && end <= Date.now())) throw Error('Supply a log and a completed UTC window (ISO timestamps ending in Z).');
  const file = await open(values.log, 'r');
  let data, skippedPrefix;
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw Error('Expected a regular Worker stdout log.');
    const offset = Math.max(0, stat.size - maxBytes);
    skippedPrefix = offset > 0;
    data = Buffer.alloc(stat.size - offset);
    let read = 0;
    while (read < data.length) {
      const {bytesRead} = await file.read(data, read, data.length - read, offset + read);
      if (!bytesRead) throw Error('Log changed during collection. Retry with a stable log.');
      read += bytesRead;
    }
  } finally { await file.close(); }
  const lines = data.toString('utf8').split('\n');
  lines.pop(); // A concurrently appended final line may still be incomplete.
  if (skippedPrefix) lines.shift();
  const byWorker = {};
  const counts = {read: 0, write: 0, list: 0, delete: 0};
  let batches = 0, malformedInScan = 0, crossingBoundary = 0, earliest = Infinity, latest = 0;
  for (const line of lines) {
    if (!line.startsWith(marker)) continue;
    const batch = parseKvUsage(line);
    if (!batch) { malformedInScan++; continue; }
    if (batch.endMs <= start || batch.startMs >= end) continue;
    if (batch.startMs < start || batch.endMs > end) { crossingBoundary++; continue; }
    batches++;
    earliest = Math.min(earliest, batch.startMs);
    latest = Math.max(latest, batch.endMs);
    const bindings = byWorker[batch.worker] ??= {};
    for (const [key, n] of Object.entries(batch.operations)) {
      bindings[key] = (bindings[key] ?? 0) + n;
      counts[key.split('/')[1]] += n;
    }
  }
  const report = {
    mode: 'open-orange-kv-window', start: values.start, end: values.end,
    completeBatches: batches, crossingBoundary, malformedInScan, skippedLogPrefix: skippedPrefix,
    firstBatchStart: batches ? new Date(earliest).toISOString() : null,
    lastBatchEnd: batches ? new Date(latest).toISOString() : null,
    observedKvOperations: batches ? counts : null, byWorker,
    cloudflareEquivalentKvUsd: batches ? Object.entries(counts).reduce((usd, [op,n]) => usd + n * rates[op], 0) / 1e6 : null,
    ratesUsdPerMillion: rates, pricingSource: 'https://developers.cloudflare.com/kv/platform/pricing/',
    coverage: 'Complete logged Worker KV batches only, including attempted operations. Excludes host costs, other bindings, storage and account allowances.',
  };
  if (values.save) console.error('Saved ' + await saveCostReport(report));
  console.log(JSON.stringify(report, null, 2));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
