'use strict';

const { resolveCloudflareDeployToken } = require('./cloudflare-deploy-auth.cjs');
const ACCOUNT_ID = '8ccd8a0c0c37fbe50594937c55680004';
const BUCKET = 'aglit-package-artifacts';
const NONCE_RULES = ['managed-model/nonces/', 'managed-notification/nonces/', 'employee-delegation/nonces/', 'third-party-api/nonces/'].map(prefix => ({
  id: `aglit-${prefix.split('/')[0]}-nonce-retention`,
  enabled: true,
  conditions: { prefix },
  // Signed requests expire within ten minutes, including permitted future skew.
  deleteObjectsTransition: { condition: { type: 'Age', maxAge: 86400 } },
}));

function mergeNonceRules(existing) {
  const rules = [...existing];
  for (const rule of NONCE_RULES) {
    const previous = rules.find(item => item.id === rule.id);
    if (previous && JSON.stringify(previous) !== JSON.stringify(rule)) {
      throw new Error(`Conflicting lifecycle rule: ${rule.id}`);
    }
    if (!previous) rules.push(rule);
  }
  return rules;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--apply'))
    throw new Error('Usage: cloudflare-nonce-retention.cjs [--apply]');
  const token = resolveCloudflareDeployToken();
  const url = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/r2/buckets/${BUCKET}/lifecycle`;
  async function request(method, rules) {
    const response = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(rules ? { body: JSON.stringify({ rules }) } : {}),
    });
    const body = await response.json();
    if (!response.ok || !body.success)
      throw new Error(`Lifecycle ${method} failed (HTTP ${response.status})`);
    return body.result;
  }
  const before = await request('GET');
  const rules = mergeNonceRules(before.rules ?? []);
  console.log(JSON.stringify({ account: ACCOUNT_ID, bucket: BUCKET, rules }, null, 2));
  if (!args.includes('--apply')) return;
  // Recheck before replacing the complete rule set to catch concurrent changes.
  const current = await request('GET');
  if (JSON.stringify(current) !== JSON.stringify(before))
    throw new Error('Lifecycle rules changed concurrently; retry after review');
  await request('PUT', rules);
  const after = await request('GET');
  for (const rule of rules) {
    if (!after.rules?.some(item => JSON.stringify(item) === JSON.stringify(rule))) {
      throw new Error(`Lifecycle readback differs for ${rule.id}`);
    }
  }
  console.log('Nonce retention applied and verified; other lifecycle rules preserved.');
}

module.exports = { mergeNonceRules };
if (require.main === module)
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
