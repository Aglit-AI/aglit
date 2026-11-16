'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { createInterface } = require('node:readline/promises');
const { privateText } = require('./server-local-testing.cjs');

const targets = ['local', 'host', 'kubernetes', 'aws', 'azure', 'gcp', 'cloudflare'];
const ingressModes = ['loopback', 'tailscale', 'existing-https', 'private-tailscale'];
const fields = {
  kubernetes: ['context', 'namespace', 'storageClassName', 'image', 'proxyImage', 'configMap', 'authSecret'],
  test: ['image', 'proxyImage'],
  cloudflare: ['accountId', 'worker', 'versionId'],
  host: ['connectionFile'],
};

function json(value, key, fallback) {
  if (value === undefined || value === '') return fallback;
  try { return JSON.parse(value); }
  catch { throw Error(key + ' must contain valid JSON.'); }
}

function envLine(key, value) {
  value = String(value);
  for (const quote of ["'", '"', String.fromCharCode(96)]) {
    if (!value.includes(quote) && !(quote === '"' && /\\[nr]/.test(value))) {
      return key + '=' + quote + value + quote + '\n';
    }
  }
  throw Error(key + ' contains a combination of quotes that cannot be written safely to .env.');
}

function jsonLine(key, value) {
  return envLine(key, JSON.stringify(value).replaceAll("'", '\\u0027'));
}

function readProfile(file) {
  const env = parseEnv(privateText(file));
  const providers = json(env.AUTH_PROVIDERS, 'AUTH_PROVIDERS', []);
  const options = json(env.AGLIT_SERVER_OPTIONS, 'AGLIT_SERVER_OPTIONS', {});
  const deployment = json(env.AGLIT_DEPLOYMENT, 'AGLIT_DEPLOYMENT', {});
  if (!Array.isArray(providers) || providers.length > 16) throw Error('AUTH_PROVIDERS must be an array with at most 16 entries.');
  for (const [key, value] of [['AGLIT_SERVER_OPTIONS', options], ['AGLIT_DEPLOYMENT', deployment]]) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(key + ' must be a JSON object.');
  }
  if (env.AGLIT_TARGET && !targets.includes(env.AGLIT_TARGET)) throw Error('Unknown AGLIT_TARGET.');
  if (env.AGLIT_INGRESS && !ingressModes.includes(env.AGLIT_INGRESS)) throw Error('Unknown AGLIT_INGRESS.');
  if (env.AGLIT_INGRESS === 'private-tailscale' && env.AGLIT_TARGET !== 'host') {
    throw Error('Private Tailscale with a custom domain requires an existing host gateway.');
  }
  if (env.AGLIT_INGRESS === 'tailscale' && env.AGLIT_APP_ORIGIN &&
      !/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net(?::[0-9]+)?$/.test(env.AGLIT_APP_ORIGIN)) {
    throw Error('Set a Tailscale HTTPS origin, or choose existing-https for a custom domain.');
  }

  const missing = [], seen = new Set();
  const secrets = Object.fromEntries(Object.entries(env).filter(([key]) => key !== 'AUTH_PROVIDERS' && /^AUTH_[A-Z0-9_]+$/.test(key)));
  const authProviders = providers.map(provider => {
    if (!provider || typeof provider !== 'object' || Array.isArray(provider) ||
        !/^[a-z][a-z0-9-]{0,47}$/.test(provider.id ?? '') || seen.has(provider.id)) {
      throw Error('Each auth provider needs a unique lowercase id.');
    }
    seen.add(provider.id);
    const { clientSecret, ...settings } = provider;
    if (!settings.issuer || !settings.clientId || !settings.displayName) {
      missing.push('issuer, client ID, or display name for ' + settings.id);
    }
    if (clientSecret !== undefined) {
      const key = 'AUTH_OIDC_' + settings.id.replaceAll('-', '_').toUpperCase() + '_CLIENT_SECRET';
      if (typeof clientSecret !== 'string' || settings.clientSecretEnv || Object.hasOwn(secrets, key)) {
        throw Error('Choose one secret source for ' + settings.id + '.');
      }
      settings.clientSecretEnv = key;
      secrets[key] = clientSecret;
    }
    if (settings.clientSecretEnv && !secrets[settings.clientSecretEnv]) missing.push('OAuth secret for ' + settings.id);
    return settings;
  });

  const config = {
    ...options, publicOrigin: env.AGLIT_APP_ORIGIN, port: Number(env.AGLIT_PORT || '59090'),
    allowedLoginDomains: json(env.AGLIT_ALLOWED_LOGIN_DOMAINS, 'AGLIT_ALLOWED_LOGIN_DOMAINS', []),
    allowLoopbackHttp: env.AGLIT_INGRESS === 'loopback', authProviders,
    runtimeVersion: env.AGLIT_SERVER_VERSION, deployment: { ...deployment, provider: env.AGLIT_TARGET || 'local' },
  };
  if (!['host', 'cloudflare'].includes(config.deployment.provider)) {
    if (!config.publicOrigin) missing.push('public origin');
    if (!authProviders.length && !options.builtinAuth) missing.push('an auth provider');
  }
  return { env, config, missing, authEnv: Object.entries(secrets).map(([key, value]) => envLine(key, value)).join('') };
}

function missingTarget(config, localTesting) {
  const provider = config.deployment.provider;
  if (provider === 'local') return ['a deployment target'];
  const required = fields[localTesting && provider === 'kubernetes' ? 'test' : provider] ??
    (['aws', 'azure', 'gcp'].includes(provider) ? fields.kubernetes : []);
  return required.filter(key => !config.deployment[key]).map(key => 'deployment ' + key);
}

function interactive() {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY && !process.env.CI);
}

async function initialize(file, localTesting) {
  const exists = fs.existsSync(file);
  const env = exists ? parseEnv(privateText(file)) : {};
  if (env.AGLIT_MANAGED_RELEASE === 'public-api') {
    process.stdout.write('Managed Public API profile: ' + file + '\nUse server validate to check its existing operator settings.\n');
    return;
  }
  const providers = json(env.AUTH_PROVIDERS, 'AUTH_PROVIDERS', []);
  if (!Array.isArray(providers)) throw Error('AUTH_PROVIDERS must be a JSON array.');
  const deployment = json(env.AGLIT_DEPLOYMENT, 'AGLIT_DEPLOYMENT', {});
  let target = env.AGLIT_TARGET || (localTesting ? 'kubernetes' : 'local');
  let ingress = env.AGLIT_INGRESS || (target === 'local' || localTesting ? 'loopback' : 'existing-https');
  let origin = env.AGLIT_APP_ORIGIN || (ingress === 'loopback' ? 'http://127.0.0.1:59090' : '');
  if (interactive()) {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    const question = async (label, fallback = '') =>
      (await terminal.question(label + (fallback ? ' [' + fallback + ']' : '') + ': ')).trim() || fallback;
    try {
      target = await question('Target (' + targets.join(', ') + ')', target);
      if (!targets.includes(target)) throw Error('Choose a supported target.');
      ingress = await question('Ingress (' + ingressModes.join(', ') + ')', ingress);
      if (!ingressModes.includes(ingress)) throw Error('Choose a supported ingress.');
      origin = await question('Origin users open', origin);
      const targetFields = fields[localTesting && target === 'kubernetes' ? 'test' : target]
        ?? (['aws', 'azure', 'gcp'].includes(target) ? fields.kubernetes : []);
      for (const key of targetFields) deployment[key] = await question(key, deployment[key]);
      if (!['cloudflare', 'host'].includes(target) && !env.AGLIT_SERVER_OPTIONS) {
        const ids = await question('OIDC provider IDs (comma-separated)', providers.map(provider => provider.id).join(',') || 'work');
        const requested = [...new Set(ids.split(',').map(id => id.trim()))];
        const updated = [];
        for (const id of requested) {
          if (!/^[a-z][a-z0-9-]{0,47}$/.test(id)) throw Error('Use lowercase OIDC provider IDs.');
          const old = providers.find(provider => provider.id === id) || {};
          const provider = { ...old, id, type: 'oidc' };
          provider.displayName = await question(id + ' display name', old.displayName || id);
          provider.issuer = await question(id + ' issuer', old.issuer);
          provider.clientId = await question(id + ' client ID', old.clientId);
          if (!provider.clientSecretEnv && provider.tokenEndpointAuthMethod !== 'none') provider.clientSecret ??= '';
          updated.push(provider);
        }
        providers.splice(0, providers.length, ...updated);
      }
    } finally { terminal.close(); }
  } else if (exists) {
    process.stdout.write('Edit the existing private configuration at ' + file + '.\n');
    return;
  } else if (!providers.length && !['cloudflare', 'host'].includes(target)) {
    providers.push({ id: 'work', type: 'oidc', displayName: 'Work', issuer: '', clientId: '', clientSecret: '' });
  }

  delete deployment.provider;
  for (const key of ['AGLIT_TARGET', 'AGLIT_INGRESS', 'AGLIT_APP_ORIGIN', 'AGLIT_DEPLOYMENT', 'AUTH_PROVIDERS']) delete env[key];
  const content = envLine('AGLIT_TARGET', target) + envLine('AGLIT_INGRESS', ingress) +
    envLine('AGLIT_APP_ORIGIN', origin) + jsonLine('AUTH_PROVIDERS', providers) +
    jsonLine('AGLIT_DEPLOYMENT', deployment) +
    Object.entries(env).map(([key, value]) => envLine(key, value)).join('');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = fs.mkdtempSync(path.join(path.dirname(file), '.setup-'));
  try {
    const next = path.join(temp, '.env');
    fs.writeFileSync(next, content, { flag: 'wx', mode: 0o600 });
    if (exists) fs.renameSync(next, file);
    else fs.linkSync(next, file);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  process.stdout.write('Saved ' + file + '. Fill any blank OAuth secrets there.\n');
  for (const provider of providers) if (origin) {
    process.stdout.write('OAuth callback for ' + provider.id + ': ' + origin + '/auth/providers/' + provider.id + '/callback\n');
  }
}

module.exports = { initialize, readProfile, interactive, missingTarget };
