#!/usr/bin/env node
// Operator tool: grant (or revoke) a team's access to an Aglit Account Pool.
// Writes `model-team:<teamId>` in the Production MODEL_COMPANY_ALLOWLIST KV namespace.
// The record holds only a pool id, model ids and a daily token limit; never a credential.
//
//   node packages/public-api/scripts/grant-team-model-pool.mjs --team-id TEAM --pool-device DEVICE_ID \
//     --models gpt-6-astra --daily-token-limit 5000000 [--tier demo] [--attribute-users]
//     [--user-daily-token-limit 1000000] [--apply]
//   node packages/public-api/scripts/grant-team-model-pool.mjs --team-id TEAM --show
//   node packages/public-api/scripts/grant-team-model-pool.mjs --team-id TEAM --disable [--apply]
//
// Without --apply it prints the record it would write. Production writes require
// explicit human approval (docs/agent-guidance/standing-policies.md).
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const auth = require(join(root, 'scripts/deploy/cloudflare-deploy-auth.cjs'));

const args = process.argv.slice(2);
const flag = name => args.includes(name);
const value = name => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const teamId = value('--team-id')?.trim();
if (!teamId || teamId.length > 200 || /[\s/]/.test(teamId)) throw Error('--team-id is required');

const wrangler = readFileSync(join(root, 'packages/public-api/wrangler.toml'), 'utf8');
const namespaceId = wrangler.match(/binding = "MODEL_COMPANY_ALLOWLIST"\s*\nid = "([0-9a-f]{32})"/)?.[1];
if (!namespaceId) throw Error('MODEL_COMPANY_ALLOWLIST namespace id not found in wrangler.toml');
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID || '8ccd8a0c0c37fbe50594937c55680004';
const key = `model-team:${teamId}`;
const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/storage/kv/namespaces/${namespaceId}/values/${encodeURIComponent(key)}`;
const token = () => auth.resolveCloudflareDeployToken();

const read = async () => {
  const response = await fetch(endpoint, { headers: { Authorization: `Bearer ${token()}` }, redirect: 'error' });
  if (response.status === 404) return null;
  if (!response.ok) throw Error(`KV read failed: ${response.status}`);
  return JSON.parse(await response.text());
};

if (flag('--show')) {
  console.log(JSON.stringify({ key, record: await read() }, null, 2));
  process.exit(0);
}

let record;
if (flag('--unlimited')) {
  if (args.some(arg => !['--unlimited', '--team-id', teamId, '--apply'].includes(arg)))
    throw Error('--unlimited only updates the allowance of an existing team pool');
  const current = await read();
  if (current?.teamId !== teamId || current.enabled !== true || !current.poolId || current.poolDeviceId)
    throw Error('An enabled model-proxy-service team pool is required');
  record = { ...current, dailyTokenLimit: 999_999_999_999_999, updatedAt: new Date().toISOString() };
} else if (flag('--disable')) {
  const current = await read();
  if (!current) throw Error(`${key} does not exist`);
  record = { ...current, enabled: false };
} else {
  const poolDeviceId = value('--pool-device')?.trim().toLowerCase();
  const poolId = poolDeviceId ? undefined : value('--pool')?.trim().toLowerCase();
  const models = (value('--models') ?? '').split(',').map(model => model.trim()).filter(Boolean);
  const hosted = flag('--discover-host-models');
  if (hosted && (!poolDeviceId || flag('--models') || flag('--model-providers') || flag('--pool')))
    throw Error('--discover-host-models requires only --pool-device as the model source');
  const dailyTokenLimit = Number(value('--daily-token-limit'));
  const tier = value('--tier') ?? 'demo';
  if (poolDeviceId ? !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(poolDeviceId)
      : !poolId || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(poolId) || ['default'].includes(poolId) || /^(local|device)/.test(poolId))
    throw Error('Pass --pool-device DEVICE_ID (a computer hosting the pool) or --pool POOL_ID (model-proxy-service pool)');
  if (!hosted && (!models.length || models.length > 32 || models.some(model => !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(model))))
    throw Error('--models must list 1-32 model ids');
  const modelProviders = flag('--model-providers') ? Object.fromEntries(
    (value('--model-providers') ?? '').split(',').map(assignment => {
      const [model, provider, ...extra] = assignment.trim().split('=');
      if (extra.length || !models.includes(model) || !['codex', 'claude', 'gemini', 'grok'].includes(provider))
        throw Error('--model-providers must list model=provider pairs for models in --models');
      return [model, provider];
    }),
  ) : undefined;
  if (!Number.isSafeInteger(dailyTokenLimit) || dailyTokenLimit <= 0) throw Error('--daily-token-limit must be a positive integer');
  if (!['demo', 'business'].includes(tier)) throw Error('--tier must be demo or business');
  // Per-user attribution signs the device owner's email into team-v2 dispatches; pool-device grants only,
  // and only once the pool computer runs a build that accepts team-v2.
  const attributeUsers = flag('--attribute-users');
  const userLimitValue = value('--user-daily-token-limit');
  const userDailyTokenLimit = userLimitValue === undefined ? undefined : Number(userLimitValue);
  if (attributeUsers && !poolDeviceId) throw Error('--attribute-users requires --pool-device');
  if (userDailyTokenLimit !== undefined && (!attributeUsers || !Number.isSafeInteger(userDailyTokenLimit) || userDailyTokenLimit <= 0))
    throw Error('--user-daily-token-limit must be a positive integer and requires --attribute-users');
  record = { teamId, ...(poolDeviceId ? { poolDeviceId } : { poolId }), tier, enabled: true, models: hosted ? 'hosted' : models, dailyTokenLimit,
    ...(modelProviders ? { modelProviders } : {}),
    ...(attributeUsers ? { attributeUsers: true } : {}), ...(userDailyTokenLimit ? { userDailyTokenLimit } : {}),
    updatedAt: new Date().toISOString() };
}

console.log(JSON.stringify({ key, record, apply: flag('--apply') }, null, 2));
if (!flag('--apply')) {
  console.log('Dry run. Re-run with --apply to write this Production record.');
  process.exit(0);
}
const response = await fetch(endpoint, {
  method: 'PUT', redirect: 'error', body: JSON.stringify(record),
  headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'text/plain' },
});
if (!response.ok) throw Error(`KV write failed: ${response.status}`);
const written = await read();
if (JSON.stringify(written) !== JSON.stringify(record)) throw Error('KV read-back did not match');
console.log(`Wrote ${key}.`);
