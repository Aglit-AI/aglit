#!/usr/bin/env node
'use strict';

const { spawn } = require('node:child_process');
const { createHash, createHmac, randomBytes, randomUUID } = require('node:crypto');
const { readFile, mkdtemp, rm } = require('node:fs/promises');
const { createRequire } = require('node:module');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { saveCostReport } = require('./cloudflare-cost-history.cjs');

async function runMeter(origin, args, session) {
  const child = spawn(process.execPath, [path.join(__dirname, 'cloudflare-cost.cjs'),
    '--origin', origin, '--trace', ...args, ...(session ? ['--session'] : [])],
    { stdio: ['ignore', 'pipe', 'inherit'], env: { PATH: process.env.PATH, AGLIT_COST_SESSION: session ?? '' } });
  let json = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { json += chunk; });
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  const report = json ? JSON.parse(json) : null;
  if (code !== 0 || !report) throw Error('Cost measurement failed: ' +
    (report?.cases.map(({ label, statuses }) => label + ' ' + JSON.stringify(statuses)).join(', ') ?? 'no report'));
  return report;
}

async function seedSession(runtime, bindings, secret) {
  const email = 'cloudflare-cost@example.invalid';
  const id = randomUUID();
  const userId = randomUUID();
  const sid = randomUUID();
  const iat = new Date();
  const exp = new Date(+iat + 3_600_000);
  const userKv = await runtime.getKVNamespace('USER_REGISTRY');
  const emailKv = await runtime.getKVNamespace('EMAIL_TO_USER_ID');
  await userKv.put('user:' + id, JSON.stringify({ id, userId, email, firstName: 'Benchmark',
    lastName: 'Account', createdAt: iat.toISOString(), updatedAt: iat.toISOString() }));
  await emailKv.put(email, id);
  if (bindings.SESSION_AUTHORITY) {
    const passkeys = await runtime.getDurableObjectNamespace('PASSKEY_STATE');
    const accountId = createHash('sha256').update('aglit-passkeys:' + email).digest('hex');
    const response = await passkeys.get(passkeys.idFromName(accountId)).fetch('https://passkeys.internal/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-aglit-passkey-account': accountId },
      body: JSON.stringify({ sessionId: sid, expiresAt: +exp }),
    });
    await response.text();
    if (!response.ok) throw Error('Synthetic session setup failed.');
  }
  const claims = Buffer.from(JSON.stringify({ sid, uid: id, email, iat, exp, csrf: randomUUID() })).toString('base64url');
  return 's1.' + claims + '.' + createHmac('sha256', secret).update(claims).digest('base64url');
}

async function main() {
  const { values } = parseArgs({ options: {
    dist: { type: 'string' }, 'miniflare-root': { type: 'string' },
    samples: { type: 'string', default: '15' }, 'cpu-ms': { type: 'string' }, save: { type: 'boolean' },
  } });
  if (!values.dist || !values['miniflare-root']) {
    throw Error('Usage: node cloudflare-cost-replay.cjs --dist <installed server dist> --miniflare-root <isolated install> [--samples 15] [--save]');
  }
  const dir = path.resolve(values.dist);
  const manifest = JSON.parse(await readFile(path.join(dir, 'bindings.json'), 'utf8'));
  const load = createRequire(path.join(path.resolve(values['miniflare-root']), 'package.json'));
  const { Miniflare, Response } = load('miniflare');
  const state = await mkdtemp(path.join(tmpdir(), 'aglit-cost-state-'));
  const stagingOrigin = 'https://staging.aglit.ai';
  const secret = randomBytes(32).toString('hex');
  const bindings = {
    ENVIRONMENT: 'staging', AGLIT_DEPLOYMENT_MODE: 'self-hosted', AGLIT_BILLING_PROVIDER: 'stripe',
    AGLIT_APP_ORIGIN: stagingOrigin, DOMAIN_NAME: 'staging.aglit.ai',
    AGLIT_DEVICE_TRANSPORT: 'private', AGLIT_DEVICE_TRANSPORT_PROVIDER: 'tailscale',
    AGLIT_DATADOG_LOGS_ENABLED: '0', AGLIT_DATADOG_METRICS_ENABLED: '0',
    AGLIT_AUTH_BUILTIN_PROVIDERS: 'google,apple', GOOGLE_LOGIN_CLIENT_ID: '1000-benchmark.apps.googleusercontent.com',
    APPLE_CLIENT_ID: 'ai.aglit.cost-benchmark', GOOGLE_LOGIN_CLIENT_SECRET: 'benchmark-placeholder',
    STRIPE_SECRET_KEY: 'sk_test_benchmark_placeholder', STRIPE_WEBHOOK_SECRET: 'whsec_benchmark_placeholder',
    STRIPE_WEB_PRO_PRICE_ID: 'price_benchmark_placeholder', SESSION_HMAC_SECRET: secret,
  };
  const options = {
    modules: true, modulesRoot: dir, compatibilityDate: manifest.compatibilityDate,
    compatibilityFlags: manifest.compatibilityFlags, bindings,
    outboundService: () => new Response('External services are disabled in this replay', { status: 503 }),
  };
  let runtime;
  try {
    runtime = new Miniflare({
      host: '127.0.0.1', port: 0, upstream: stagingOrigin, cf: false,
      defaultPersistRoot: state, unsafeObservability: true, unsafeLocalExplorer: true,
      workers: [
        { ...options, name: 'aglit-enterprise-server', scriptPath: path.join(dir, 'worker.js'),
          kvNamespaces: manifest.kv, r2Buckets: manifest.r2, durableObjects: manifest.durableObjects,
          serviceBindings: { NOTIFICATION_CAPABILITIES: 'aglit-enterprise-notification' } },
        { ...options, name: 'aglit-enterprise-notification', scriptPath: path.join(dir, 'notification-worker.js'),
          kvNamespaces: manifest.kv.filter((name) => ['SUBDOMAIN_REGISTRY', 'SCOPED_REMOTE_DEVICES'].includes(name)) },
      ],
    });
    const origin = (await runtime.ready).origin;
    const args = ['--samples', values.samples, ...(values['cpu-ms'] ? ['--cpu-ms', values['cpu-ms']] : [])];
    const publicReport = await runMeter(origin, args);
    const session = await seedSession(runtime, manifest.durableObjects, secret);
    const headers = { 'x-aglit-public-chat-session': session };
    for (const route of ['/me', '/api/users/me/devices']) {
      const response = await fetch(origin + route, { headers, signal: AbortSignal.timeout(5_000) });
      await response.text();
      if (response.status !== 200) throw Error('Synthetic authentication for ' + route + ' returned HTTP ' + response.status);
    }
    const accountReport = await runMeter(origin, [...args, '--case', 'profile=/me', '--case', 'inventory=/api/users/me/devices'], session);
    const report = { ...publicReport, origin: stagingOrigin, mode: 'staging-artifact-replay',
      cases: [...publicReport.cases, ...accountReport.cases] };
    if (values.save) {
      report.artifactsSha256 = Object.fromEntries(await Promise.all(
        ['worker.js', 'notification-worker.js', 'bindings.json'].map(async (file) =>
          [file, createHash('sha256').update(await readFile(path.join(dir, file))).digest('hex')])
      ));
      console.error('Saved cost history to ' + await saveCostReport(report));
    }
    console.log(JSON.stringify(report, null, 2));
  } finally {
    try { await runtime?.dispose(); } finally { await rm(state, { recursive: true, force: true }); }
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
