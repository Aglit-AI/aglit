#!/usr/bin/env node
'use strict';

const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { resolveCloudflareDeployToken } = require('../deploy/cloudflare-deploy-auth.cjs');

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') {
    console.log('Usage: node scripts/mobile/subscription-trial.cjs show|set|reset --email <email> [--started-at <ISO date> --reason <reason>]. set changes only the operator trial override; set preserves the existing 30-day operator grant; reset restores the real account creation date and its original trial policy. Requires the provisioned Cloudflare KV operator credential.');
    return;
  }
  const [action, ...rest] = args;
  if (!['show', 'set', 'reset'].includes(action) || rest.length % 2) throw Error('Invalid command. Use --help.');
  const options = {};
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i], value = rest[i + 1];
    if (!['--email', '--started-at', '--reason'].includes(key) || Object.hasOwn(options, key) || !value) throw Error('Unknown, duplicate or missing argument');
    options[key] = value;
  }
  const email = options['--email']?.trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw Error('A valid account email is required');
  if (action !== 'set' && options['--started-at'] !== undefined) throw Error('--started-at is only allowed with set');
  if (action === 'show' && options['--reason'] !== undefined) throw Error('--reason is only allowed with a mutation');
  const reason = options['--reason']?.trim();
  if (action !== 'show' && (!reason || reason.length > 240 || /[\r\n\0]/.test(reason))) throw Error('A one-line reason of 1–240 characters is required');
  const date = options['--started-at'];
  const parsed = date && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(date) ? Date.parse(date) : NaN;
  if (action === 'set' && (!Number.isFinite(parsed) || parsed > Date.now() || ![new Date(parsed).toISOString(), new Date(parsed).toISOString().replace('.000Z', 'Z')].includes(date))) throw Error('--started-at must be a UTC ISO date no later than now');
  const config = readFileSync(resolve(__dirname, '../../packages/public-api/wrangler.toml'), 'utf8');
  const account = config.match(/^account_id\s*=\s*"([a-f0-9]{32})"/m)?.[1];
  const namespace = name => {
    const block = config.split('[[kv_namespaces]]').slice(1).find(value => value.match(/^binding\s*=\s*"([^"]+)"/m)?.[1] === name);
    return block?.match(/^id\s*=\s*"([a-f0-9]{32})"/m)?.[1];
  };
  const users = namespace('USER_REGISTRY'), emails = namespace('EMAIL_TO_USER_ID');
  if (!account || !users || !emails) throw Error('Canonical production KV configuration is unavailable');
  const token = resolveCloudflareDeployToken();
  const base = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/storage/kv/namespaces/';
  const request = async (ns, key, method = 'GET', value) => {
    const response = await fetch(base + ns + '/values/' + encodeURIComponent(key), {
      method, headers: { Authorization: 'Bearer ' + token, ...(value === undefined ? {} : { 'Content-Type': 'text/plain' }) },
      body: value, signal: AbortSignal.timeout(15000),
    });
    if (method === 'GET' && response.status === 404) return null;
    if (!response.ok) throw Error('Cloudflare KV operation failed (' + response.status + '); credential contents withheld');
    return response.text();
  };
  const userId = await request(emails, email);
  if (!userId) throw Error('Account not found');
  const raw = await request(users, 'user:' + userId);
  if (!raw) throw Error('Canonical account not found');
  const user = JSON.parse(raw);
  if (user.id !== userId || user.email?.trim().toLowerCase() !== email) throw Error('Canonical account mapping does not match');
  if (user.accountTrialPolicy !== undefined && user.accountTrialPolicy !== 'seven-days-v1') throw Error('Invalid account trial policy');
  const key = 'subscription-trial-start:v1:' + userId;
  const prior = await request(users, key);
  const before = prior === null ? null : JSON.parse(prior);
  const next = action === 'set' ? { version: 1, startedAt: new Date(parsed).toISOString(), updatedAt: new Date().toISOString(), reason } : null;
  if (action === 'set') await request(users, key, 'PUT', JSON.stringify(next));
  if (action === 'reset') await request(users, key, 'DELETE');
  const override = action === 'show' ? before : next;
  const trialDays = override !== null ? 30 : user.accountTrialPolicy === 'seven-days-v1' ? 7 : 30;
  const effective = Date.parse(override?.startedAt ?? user.createdAt);
  console.log(JSON.stringify({
    action, email, accountCreatedAt: user.createdAt, trialDays,
    previousOverride: before, override,
    trialStartedAt: Number.isFinite(effective) ? new Date(effective).toISOString() : null,
    trialExpiresAt: Number.isFinite(effective) ? new Date(effective + trialDays * 86400000).toISOString() : null,
    trialActive: Number.isFinite(effective) && effective <= Date.now() && effective + trialDays * 86400000 > Date.now(),
    ...(action === 'show' ? {} : { reason, note: 'KV changes may take up to 60 seconds to reach cached access checks. Store purchases and billing are unchanged.' }),
  }, null, 2));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
