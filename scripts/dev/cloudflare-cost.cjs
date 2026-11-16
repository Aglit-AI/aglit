#!/usr/bin/env node
'use strict';

const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { setTimeout: delay } = require('node:timers/promises');
const { parseArgs } = require('node:util');
const { saveCostReport } = require('./cloudflare-cost-history.cjs');

// USD per million units, Workers Paid and R2 Standard. Before monthly allowances.
const rates = {
  workerRequests: 0.30, workerCpuMs: 0.02,
  kvReads: 0.50, kvWrites: 5, kvLists: 5, kvDeletes: 5,
  r2ClassA: 4.50, r2ClassB: 0.36,
  durableObjectRequests: 0.15, durableObjectRowsRead: 0.001, durableObjectRowsWritten: 1,
};
const operations = {
  kv_get: 'kvReads', kv_getWithMetadata: 'kvReads', kv_put: 'kvWrites',
  kv_list: 'kvLists', kv_delete: 'kvDeletes',
  r2_put: 'r2ClassA', r2_list: 'r2ClassA', r2_createMultipartUpload: 'r2ClassA',
  r2_uploadPart: 'r2ClassA', r2_completeMultipartUpload: 'r2ClassA',
  r2_get: 'r2ClassB', r2_head: 'r2ClassB', durable_object_subrequest: 'durableObjectRequests',
};
const freeOperations = new Set(['r2_delete', 'r2_abortMultipartUpload']);

// Only read the fields used for metering and attribution. In particular, leave keys,
// SQL text, full URLs, errors, request headers and console logs in the trace store.
const spanQuery = `
  WITH roots AS (
    SELECT trace_id, span_id FROM spans
    WHERE parent_id IS NULL AND kind = 'http'
      AND substr(json_extract(attributes, '$."url.full"'), -length(?1)) = ?1
  )
  SELECT s.name, s.kind, s.duration_ms, s.span_id = r.span_id,
         json_extract(s.attributes, '$."cloudflare.binding.name"'),
         json_extract(s.attributes, '$."cloudflare.kv.query.keys.count"'),
         json_extract(s.attributes, '$."cloudflare.durable_object.response.rows_read"'),
         json_extract(s.attributes, '$."cloudflare.durable_object.response.rows_written"'),
         json_extract(s.attributes, '$."cpu_time_ms"'),
         json_extract(s.attributes, '$."cache.response.cache_status"')
  FROM spans AS s JOIN roots AS r USING(trace_id)
  WHERE instr(coalesce(json_extract(s.attributes, '$."db.query.text"'), ''), '__miniflare_do_name') = 0
  LIMIT 4001
`;
const round = (value) => Number(value.toFixed(4));
const percentile = (values, quantile) => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted.length ? round(sorted[Math.ceil(sorted.length * quantile) - 1]) : null;
};

async function querySpans(origin, suffix, samples) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const response = await fetch(new URL('/cdn-cgi/explorer/api/local/observability/query', origin), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      redirect: 'error',
      body: JSON.stringify({ sql: spanQuery, params: [suffix] }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
      throw Error('Local tracing query unavailable. Enable tracing and Local Explorer in an isolated runtime.');
    }
    const data = await response.json();
    const rows = data.result?.rows;
    if (!data.success || !Array.isArray(rows) || rows.length >= 4001) {
      throw Error('Trace query failed or reached its 4,000-span limit. Check Miniflare support or reduce samples.');
    }
    const roots = rows.filter((row) => row[3]);
    if (roots.length > samples) throw Error('Extra invocations matched the measurement run.');
    if (roots.length === samples && rows.every((row) => Number.isFinite(row[2]))) return rows;
    await delay(150);
  }
  throw Error('Incomplete trace capture. Check the route reaches the Worker or reduce sample count.');
}

function summarize(rows, samples, calibratedCpu) {
  const units = { workerRequests: samples };
  const byOperation = new Map();
  const unpriced = new Map();
  const rootWall = [];
  const rootCpu = [];
  const increment = (key, count) => { units[key] = (units[key] ?? 0) + count; };
  for (const [name, kind, duration, root, binding, keys, rowsRead, rowsWritten, cpu, cacheStatus] of rows) {
    if (root) {
      rootWall.push(duration);
      if (Number.isFinite(cpu)) rootCpu.push(cpu);
      continue;
    }
    if (['http', 'jsrpc'].includes(kind)) continue; // A downstream handler can be the same billed operation.
    if (!/^[a-z][a-zA-Z0-9_]{0,74}$/.test(name)) continue;
    const safeBinding = typeof binding === 'string' && /^[A-Z][A-Z0-9_]{0,69}$/.test(binding) ? binding : null;
    const label = [name, safeBinding, ['HIT', 'MISS'].includes(cacheStatus) ? cacheStatus : null].filter(Boolean).join(' ');
    const summary = byOperation.get(label) ?? { operation: label, durations: [], units: 0, marginalUsd: 0 };
    summary.durations.push(duration);
    byOperation.set(label, summary);
    const add = (metric, quantity) => {
      increment(metric, quantity);
      summary.units += quantity;
      summary.marginalUsd += quantity * rates[metric] / samples;
    };
    const metric = Object.hasOwn(operations, name) ? operations[name] : null;
    if (metric && !['kvReads', 'kvWrites', 'kvDeletes'].includes(metric)) {
      add(metric, 1);
    } else if (metric && Number.isSafeInteger(keys) && keys >= 0) {
      add(metric, keys);
    } else if (name === 'durable_object_storage_exec' && Number.isFinite(rowsRead) && Number.isFinite(rowsWritten)) {
      add('durableObjectRowsRead', rowsRead);
      add('durableObjectRowsWritten', rowsWritten);
    } else if (!freeOperations.has(name) && ['kv', 'r2', 'do', 'd1', 'queue'].includes(kind)) {
      unpriced.set(name, (unpriced.get(name) ?? 0) + 1);
    }
  }
  if (calibratedCpu !== undefined) increment('workerCpuMs', calibratedCpu * samples);
  const perMillion = Object.fromEntries(Object.entries(units).map(([metric, count]) => [metric, {
    units: round(count * 1_000_000 / samples), marginalUsd: round(count * rates[metric] / samples),
  }]));
  const operationsByLatency = [...byOperation.values()].map(({ operation, durations, units: quantity, marginalUsd }) => ({
    operation, callsPerRequest: round(durations.length / samples), unitsPerRequest: round(quantity / samples),
    summedMsPerRequest: round(durations.reduce((sum, value) => sum + value, 0) / samples),
    p95Ms: percentile(durations, 0.95), marginalUsdPerMillionRequests: round(marginalUsd),
  })).sort((a, b) => b.summedMsPerRequest - a.summedMsPerRequest || b.callsPerRequest - a.callsPerRequest);
  return {
    workerWallP50Ms: percentile(rootWall, 0.5), workerWallP95Ms: percentile(rootWall, 0.95),
    localCpuP50Ms: percentile(rootCpu, 0.5), localCpuSamples: rootCpu.length,
    perMillion, marginalUsdPerMillionRequests: round(Object.entries(units).reduce((sum, [metric, count]) =>
      sum + count * rates[metric] / samples, 0)),
    operationsByLatency, unpriced: Object.fromEntries(unpriced),
  };
}

async function probe(url, headers) {
  const start = performance.now();
  const response = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
  const ttfbMs = performance.now() - start;
  // Benchmark small read-only endpoints. Drain the body so subsequent probes reuse the connection.
  const reader = response.body?.getReader();
  let bytes = 0;
  try {
    for (let chunk; reader && !(chunk = await reader.read()).done;) {
      bytes += chunk.value.byteLength;
      if (bytes > 1024 * 1024) throw Error('Response exceeds the 1 MiB benchmark limit.');
    }
  } finally {
    if (reader) await reader.cancel();
  }
  return { status: response.status, ttfbMs, elapsedMs: performance.now() - start, bytes };
}

async function main() {
  const { values } = parseArgs({ options: {
    origin: { type: 'string' }, trace: { type: 'boolean' }, samples: { type: 'string', default: '15' },
    'warm-up': { type: 'string', default: '3' }, 'cpu-ms': { type: 'string' },
    case: { type: 'string', multiple: true }, save: { type: 'boolean' }, session: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('Usage: node scripts/dev/cloudflare-cost.cjs --origin URL [--trace] [--case label=/path] [--samples 15] [--warm-up 3] [--cpu-ms <production mean>] [--session] [--save]');
    return;
  }
  if (!values.origin) throw Error('Pass an origin or use --help.');
  const origin = new URL(values.origin);
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname);
  if (origin.href !== origin.origin + '/' || origin.username || origin.password ||
      !(origin.protocol === 'https:' || (loopback && origin.protocol === 'http:')) ||
      (values.trace && (!loopback || origin.protocol !== 'http:'))) {
    throw Error('Pass a bare HTTPS or loopback HTTP origin. --trace requires a loopback HTTP origin.');
  }
  const samples = Number(values.samples);
  const warmup = Number(values['warm-up']);
  const cpu = values['cpu-ms'] === undefined ? undefined : Number(values['cpu-ms']);
  if (!Number.isSafeInteger(samples) || samples < 1 || samples > 100 ||
      !Number.isSafeInteger(warmup) || warmup < 0 || warmup > 20 ||
      (cpu !== undefined && (!values.trace || !values['cpu-ms'].trim() || !Number.isFinite(cpu) || cpu < 0))) {
    throw Error('Use 1–100 samples, 0–20 warm-ups, and optional nonnegative production CPU ms with --trace.');
  }
  const cases = (values.case ?? ['health=/health', 'providers=/auth/providers', 'signed-out-profile=/me']).map((entry) => {
    const match = /^([a-z][a-z0-9-]{0,39})=(\/(?!\/)[a-zA-Z0-9_./-]*)$/.exec(entry);
    if (!match || new URL(match[2], origin).pathname !== match[2] || match[2].startsWith('/cdn-cgi/')) {
      throw Error('Each case must be label=/path for a small read-only GET endpoint, without query strings.');
    }
    return { label: match[1], path: match[2] };
  });
  if (cases.length > 12 || new Set(cases.map(({ label }) => label)).size !== cases.length) {
    throw Error('Use up to 12 distinct case labels.');
  }
  const headers = {};
  if (values.session) {
    if (!loopback && origin.origin !== 'https://staging.aglit.ai') throw Error('--session is limited to staging and loopback.');
    const session = process.env.AGLIT_COST_SESSION;
    if (!session || /[\r\n]/.test(session)) throw Error('Provide the authorized AGLIT_COST_SESSION header value.');
    headers['x-aglit-public-chat-session'] = session;
  }
  const reports = [];
  for (const { label, path } of cases) {
    const warmUrl = new URL(path, origin);
    const sampleUrl = new URL(warmUrl);
    if (values.trace) sampleUrl.searchParams.set('__aglit_cost', randomUUID());
    for (let index = 0; index < warmup; index++) await probe(warmUrl, headers);
    const results = [];
    for (let index = 0; index < samples; index++) results.push(await probe(sampleUrl, headers));
    const statuses = {};
    for (const { status } of results) statuses[status] = (statuses[status] ?? 0) + 1;
    if (Object.keys(statuses).length !== 1 || results.some(({ status }) =>
      status >= 500 || (values.session && (status < 200 || status >= 300)))) process.exitCode = 1;
    reports.push({
      label, path, statuses, samples, warmup,
      ttfbP50Ms: percentile(results.map((result) => result.ttfbMs), 0.5),
      ttfbP95Ms: percentile(results.map((result) => result.ttfbMs), 0.95),
      responseP95Ms: percentile(results.map((result) => result.elapsedMs), 0.95),
      responseBytesP50: percentile(results.map((result) => result.bytes), 0.5),
      ...(values.trace && summarize(await querySpans(origin, path + sampleUrl.search, samples), samples, cpu)),
    });
  }
  const report = {
    origin: origin.origin, mode: values.trace ? 'local-trace' : 'http-timing',
    ...(values.trace && { pricing: 'Workers Paid and R2 Standard, marginal rates before account allowances',
      ratesUsdPerMillionUnits: rates, productionCpuMsPerRequest: cpu ?? null,
      excludes: ['subscription, account allowances and rounding', 'live storage volume', 'Durable Object active duration and background invocations',
        'non-Cloudflare services', ...(cpu === undefined ? ['Worker CPU (provide a production average with --cpu-ms)'] : [])] }),
    cases: reports,
  };
  if (values.save && !process.exitCode) console.error('Saved cost history to ' + await saveCostReport(report));
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
