'use strict';
// Read-only admission for the canonical package queue. This never settles an
// already-published release, invokes Wrangler, changes a gate or writes state.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { resolveCloudflareDeployToken } = require('../../../scripts/deploy/cloudflare-deploy-auth.cjs');

const accountId = '8ccd8a0c0c37fbe50594937c55680004';
const bindings = [
  ['wrangler.toml', 'aglit-public-api'],
  ['wrangler-notification.toml', 'aglit-notification-capabilities'],
  ['wrangler-subdomain-proxy.toml', 'aglit-subdomain-proxy'],
  ['wrangler-third-party-api.toml', 'aglit-3p-api'],
];
// This reviewed adapter deploys public-api first, stops on its failure, and
// writes notification/APNs secrets only after successful Worker activations.
// An altered adapter requires a fresh review of those side-effect boundaries.
const deployAdapterSha256 = '555934f64210d2b26441573645940af1fbef998db30f5958f9e77be0069812e1';
const clockMarginMs = 120000;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const fail = reason => { throw Error(reason); };
const reasons = new Set(['source-changed', 'unsupported-deploy-adapter', 'worker-binding-changed', 'provider-unavailable',
  'provider-clock-unverified', 'provider-history-unverified', 'publication-baseline-unavailable',
  'publication-after-attempt-started', 'provider-state-changed']);
const category = error => reasons.has(error?.message) ? error.message : 'reconciliation-unavailable';
function time(value) {
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? parsed : NaN;
}
function providerTime(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
}
function configuredAccount(directory) {
  if (process.env.CLOUDFLARE_ACCOUNT_ID) return process.env.CLOUDFLARE_ACCOUNT_ID;
  // Match deploy-hybrid's production/local precedence without importing any
  // credential into our environment, result, child arguments or diagnostics.
  for (const name of ['.env.production', '.env.local']) {
    const file = path.join(directory, 'packages/public-api', name);
    if (!fs.existsSync(file)) continue;
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 262144 || fs.realpathSync(file) !== file) fail('worker-binding-changed');
    const text = fs.readFileSync(file, 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const match = /^CLOUDFLARE_ACCOUNT_ID\s*=(.*)$/.exec(line.trim());
      if (match) return match[1].trim().replace(/^['"]|['"]$/g, '');
    }
    return undefined;
  }
}
function inputs(value) {
  const keys = ['directory', 'sourceCommit', 'stage', 'failureFingerprint', 'startedAt', 'failedAt'];
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length ||
      Object.keys(value).some(key => !keys.includes(key)) || typeof value.directory !== 'string' ||
      !path.isAbsolute(value.directory) || !/^[a-f0-9]{40}$/.test(value.sourceCommit || '') ||
      !/^[a-z0-9][a-z0-9-]{0,63}$/.test(value.stage || '') || !/^[a-f0-9]{64}$/.test(value.failureFingerprint || '') ||
      !Number.isFinite(time(value.startedAt)) || !Number.isFinite(time(value.failedAt)) ||
      time(value.startedAt) > time(value.failedAt) || time(value.failedAt) > Date.now()) {
    fail('invalid-reconciliation-scope');
  }
}
function sourceSnapshot(directory, sourceCommit) {
  const git = args => execFileSync('git', ['--no-optional-locks', ...args], {
    cwd: directory, encoding: 'buffer', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000, maxBuffer: 262144,
  });
  try {
    if (path.normalize(directory) !== directory || fs.realpathSync(directory) !== directory ||
        git(['rev-parse', '--show-toplevel']).toString().trim() !== directory ||
        git(['rev-parse', 'HEAD']).toString().trim() !== sourceCommit) fail('source-changed');
    const frozen = relative => {
      const file = path.join(directory, relative), before = fs.lstatSync(file);
      if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size < 1 || before.size > 262144 ||
          fs.realpathSync(file) !== file) fail('source-changed');
      const bytes = fs.readFileSync(file), after = fs.lstatSync(file);
      if (['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'].some(key => before[key] !== after[key]) ||
          !git(['show', sourceCommit + ':' + relative]).equals(bytes)) fail('source-changed');
      return bytes;
    };
    const adapter = frozen('packages/public-api/infra/scripts/deploy-hybrid.js');
    if (hash(adapter) !== deployAdapterSha256) fail('unsupported-deploy-adapter');
    const manifest = JSON.parse(frozen('packages/public-api/package.json'));
    if (manifest.name !== '@aglit-ai/public-api' || manifest.scripts?.deploy !== 'pnpm run security-scan && node infra/scripts/deploy-hybrid.js' ||
        manifest.scripts.predeploy !== undefined || manifest.scripts.postdeploy !== undefined) fail('unsupported-deploy-adapter');
    const configured = configuredAccount(directory);
    if (configured && configured !== accountId) fail('worker-binding-changed');
    return bindings.map(([config, name]) => {
      const bytes = frozen('packages/public-api/' + config), text = bytes.toString('utf8');
      // Only the top-level TOML identity applies; binding entries also use name.
      const top = text.split(/^\s*\[/m)[0];
      if (top.match(/^name\s*=\s*"([^"]+)"\s*(?:#.*)?$/m)?.[1] !== name ||
          top.match(/^account_id\s*=\s*"([^"]+)"\s*(?:#.*)?$/m)?.[1] !== accountId) fail('worker-binding-changed');
      return { config, name, accountId, configSha256: hash(bytes) };
    });
  } catch (error) {
    if (['source-changed', 'unsupported-deploy-adapter', 'worker-binding-changed'].includes(error.message)) throw error;
    fail('source-changed');
  }
}
async function deployments(worker, token, since) {
  const route = 'https://api.cloudflare.com/client/v4/accounts/' + accountId + '/workers/scripts/' + worker.name + '/deployments';
  const query = new URLSearchParams({ page: '1', per_page: '100', ...(since ? { since } : {}) });
  let response;
  try {
    response = await fetch(route + '?' + query, {
      method: 'GET', headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
    });
    if (!response.ok || !response.body) fail('provider-unavailable');
    const serverTime = Date.parse(response.headers.get('date') || '');
    if (!Number.isFinite(serverTime) || Math.abs(Date.now() - serverTime) > clockMarginMs) fail('provider-clock-unverified');
    const reader = response.body.getReader(), chunks = []; let size = 0;
    try {
      for (;;) {
        const part = await reader.read(); if (part.done) break;
        size += part.value.length; if (size > 524288) fail('provider-history-unverified');
        chunks.push(Buffer.from(part.value));
      }
    } finally { await reader.cancel().catch(() => {}); }
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value.success !== true || !Array.isArray(value.errors) || value.errors.length ||
        !Array.isArray(value.result?.deployments) || value.result.deployments.length > 100 ||
        value.result_info?.page !== undefined && value.result_info.page !== 1) fail('provider-history-unverified');
    return value.result.deployments.map(item => {
      if (!item || !uuid.test(item.id || '') || !Number.isFinite(providerTime(item.created_on)) || item.strategy !== 'percentage' ||
          !Array.isArray(item.versions) || item.versions.length < 1 || item.versions.length > 2 ||
          item.versions.some(version => !uuid.test(version?.version_id || '') || typeof version.percentage !== 'number' ||
            version.percentage <= 0 || version.percentage > 100) ||
          new Set(item.versions.map(version => version.version_id)).size !== item.versions.length ||
          Math.abs(item.versions.reduce((sum, version) => sum + version.percentage, 0) - 100) > 0.000001) fail('provider-history-unverified');
      return { id: item.id, createdAt: item.created_on, versions: item.versions.map(version => ({
        versionId: version.version_id, percentage: version.percentage,
      })).sort((a, b) => a.versionId.localeCompare(b.versionId)) };
    });
  } catch (error) {
    await response?.body?.cancel().catch(() => {});
    if (['provider-unavailable', 'provider-clock-unverified', 'provider-history-unverified'].includes(error.message)) throw error;
    fail('provider-unavailable');
  }
}
async function inspectWorker(worker, token, cutoff) {
  // Cloudflare documents the first list item as the latest deployment actively
  // serving traffic. A second, since-filtered empty result excludes later writes.
  // https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/deployments/methods/list/
  const first = await deployments(worker, token);
  if (!first.length || first[0].versions.length !== 1 || first[0].versions[0].percentage !== 100) fail('publication-baseline-unavailable');
  if (first.some(item => providerTime(item.createdAt) >= cutoff)) fail('publication-after-attempt-started');
  if ((await deployments(worker, token, new Date(cutoff).toISOString())).length) fail('publication-after-attempt-started');
  const last = await deployments(worker, token);
  if (!last.length || JSON.stringify(first[0]) !== JSON.stringify(last[0]) || last.some(item => providerTime(item.createdAt) >= cutoff)) fail('provider-state-changed');
  return { ...worker, deploymentId: first[0].id, createdAt: first[0].createdAt, versionId: first[0].versions[0].versionId };
}
/** Caller retains exact queue state/fingerprint, source/signature, artifact and
 * native descendant-closure checks under its normal lock, then consumes this
 * fresh result immediately. No result authorizes a different source or stage. */
async function reconcilePublicApi(value) {
  inputs(value);
  const { directory, sourceCommit, stage, failureFingerprint } = value;
  const result = (outcome, reason, workers) => ({ outcome, reason, sourceCommit, stage, failureFingerprint,
    checkedAt: Date.now(), ...(workers ? { workers } : {}) });
  if (stage !== 'default') return result('uncertain', 'unsupported-stage');
  if (Date.now() - time(value.failedAt) < clockMarginMs) return result('uncertain', 'provider-settling');
  try {
    const workers = sourceSnapshot(directory, sourceCommit);
    let token;
    try { token = resolveCloudflareDeployToken({ execute: (command, args, options) => execFileSync(command, args, { ...options, timeout: 3000 }) }); }
    catch { return result('uncertain', 'credential-unavailable'); }
    const checked = await Promise.allSettled(workers.map(worker => inspectWorker(worker, token, time(value.startedAt) - clockMarginMs)));
    const failed = checked.find(item => item.status === 'rejected');
    if (failed) return result('uncertain', category(failed.reason));
    if (JSON.stringify(sourceSnapshot(directory, sourceCommit)) !== JSON.stringify(workers)) return result('uncertain', 'source-changed');
    return result('safe-retry', 'no-worker-activation-observed', checked.map(item => item.value));
  } catch (error) {
    return result('uncertain', category(error));
  }
}
module.exports = { reconcilePublicApi };
