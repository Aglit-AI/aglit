#!/usr/bin/env node
'use strict';

const { performance } = require('node:perf_hooks');
const { parseArgs } = require('node:util');
const { saveCostReport } = require('./cloudflare-cost-history.cjs');

const round = (value) => Number(value.toFixed(4));
const percentile = (values, quantile) => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted.length ? round(sorted[Math.ceil(sorted.length * quantile) - 1]) : null;
};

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
    origin: { type: 'string' }, samples: { type: 'string', default: '15' },
    'warm-up': { type: 'string', default: '3' },
    case: { type: 'string', multiple: true }, save: { type: 'boolean' }, session: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('Usage: node scripts/dev/cloudflare-cost.cjs --origin URL [--case label=/path] [--samples 15] [--warm-up 3] [--session] [--save]');
    return;
  }
  if (!values.origin) throw Error('Pass an origin or use --help.');
  const origin = new URL(values.origin);
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname);
  if (origin.href !== origin.origin + '/' || origin.username || origin.password ||
      !(origin.protocol === 'https:' || (loopback && origin.protocol === 'http:'))) {
    throw Error('Pass a bare HTTPS or loopback HTTP origin.');
  }
  const samples = Number(values.samples);
  const warmup = Number(values['warm-up']);
  if (!Number.isSafeInteger(samples) || samples < 1 || samples > 100 ||
      !Number.isSafeInteger(warmup) || warmup < 0 || warmup > 20) {
    throw Error('Use 1–100 samples and 0–20 warm-ups.');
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
    });
  }
  const report = {
    origin: origin.origin, mode: 'http-timing',
    cases: reports,
  };
  if (values.save && !process.exitCode) console.error('Saved cost history to ' + await saveCostReport(report));
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
