'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { createInterface } = require('node:readline/promises');
const { spawnSync } = require('node:child_process');
const { privateText } = require('./server-profile-file.cjs');

const targets = ['local', 'open-orange', 'managed-release'];
const ingressModes = ['loopback', 'tailscale', 'existing-https', 'private-tailscale'];

function tailscaleOrigin() {
  try {
    const result = spawnSync('tailscale', ['status', '--json'], { encoding: 'utf8', timeout: 3000, maxBuffer: 1024 * 1024 });
    if (result.status !== 0) return '';
    const status = JSON.parse(result.stdout);
    const hostname = status.Self?.DNSName?.replace(/\.$/, '');
    return status.BackendState === 'Running' && status.Self?.Online === true &&
      /^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(hostname ?? '') ? 'https://' + hostname : '';
  } catch { return ''; }
}

function suggestedIngress(target) {
  return target === 'local' ? 'tailscale' : 'existing-https';
}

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
  // Existing operator profiles used this target name before managed releases were explicit.
  if (env.AGLIT_TARGET === 'host') env.AGLIT_TARGET = 'managed-release';
  const providers = json(env.AUTH_PROVIDERS, 'AUTH_PROVIDERS', []);
  const options = json(env.AGLIT_SERVER_OPTIONS, 'AGLIT_SERVER_OPTIONS', {});
  const deployment = json(env.AGLIT_DEPLOYMENT, 'AGLIT_DEPLOYMENT', {});
  const sharedStorage = json(env.AGLIT_SHARED_STORAGE, 'AGLIT_SHARED_STORAGE', null);
  if (!Array.isArray(providers) || providers.length > 16) throw Error('AUTH_PROVIDERS must be an array with at most 16 entries.');
  for (const [key, value] of [['AGLIT_SERVER_OPTIONS', options], ['AGLIT_DEPLOYMENT', deployment]]) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(key + ' must be a JSON object.');
  }
  if (env.AGLIT_TARGET === 'cloudflare' && env.AGLIT_MANAGED_RELEASE !== 'public-api') {
    throw Error('Standalone Cloudflare Worker promotion has been retired. Choose a server target or deploy your Worker separately.');
  }
  if (env.AGLIT_TARGET && !targets.includes(env.AGLIT_TARGET) && env.AGLIT_TARGET !== 'cloudflare') throw Error('Unsupported AGLIT_TARGET. Choose local or open-orange for self-hosting.');
  if (env.AGLIT_OPEN_ORANGE_CONFIG_FILE !== undefined &&
      (env.AGLIT_TARGET !== 'open-orange' || !path.isAbsolute(env.AGLIT_OPEN_ORANGE_CONFIG_FILE)))
    throw Error('AGLIT_OPEN_ORANGE_CONFIG_FILE requires an absolute private file path and the open-orange target.');
  if (env.AGLIT_SHARED_STORAGE !== undefined) {
    if (!sharedStorage || typeof sharedStorage !== 'object' || Array.isArray(sharedStorage))
      throw Error('AGLIT_SHARED_STORAGE must be a JSON object.');
    if (env.AGLIT_OPEN_ORANGE_CONFIG_FILE !== undefined || env.AGLIT_MANAGED_RELEASE || env.AGLIT_TARGET === 'managed-release')
      throw Error('AGLIT_SHARED_STORAGE is for self-hosted profiles with no other shared storage configuration.');
  }
  if (env.AGLIT_MANAGED_TSIDP !== undefined && !/^[a-z][a-z0-9-]{0,47}$/.test(env.AGLIT_MANAGED_TSIDP)) throw Error('AGLIT_MANAGED_TSIDP must name the managed OIDC provider.');
  if (env.AGLIT_MANAGED_TSIDP && env.AGLIT_TARGET !== 'local') throw Error('Managed tsidp runs only with the local server target.');
  if (env.AGLIT_INGRESS && !ingressModes.includes(env.AGLIT_INGRESS)) throw Error('Unknown AGLIT_INGRESS.');
  if (env.AGLIT_INGRESS === 'private-tailscale' && env.AGLIT_TARGET !== 'managed-release') {
    throw Error('Private Tailscale with a custom domain requires an existing managed release gateway.');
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
    runtimeVersion: env.AGLIT_SERVER_VERSION, openOrangeConfigFile: env.AGLIT_OPEN_ORANGE_CONFIG_FILE,
    ...(sharedStorage ? { sharedStorage } : {}),
    ...(env.AGLIT_MANAGED_TSIDP ? { managedTsidp: env.AGLIT_MANAGED_TSIDP } : {}), deployment: { ...deployment, provider: env.AGLIT_TARGET || 'local' },
  };
  if (config.deployment.provider !== 'managed-release' && env.AGLIT_MANAGED_RELEASE !== 'public-api') {
    if (!config.publicOrigin) missing.push('public origin');
    if (!authProviders.length && !options.builtinAuth) missing.push('an auth provider');
  }
  return { env, config, missing, authEnv: Object.entries(secrets).map(([key, value]) => envLine(key, value)).join('') };
}

function interactive() {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY && !process.env.CI);
}

async function initialize(file) {
  const exists = fs.existsSync(file);
  const env = exists ? parseEnv(privateText(file)) : {};
  if (env.AGLIT_MANAGED_RELEASE === 'public-api') {
    process.stdout.write('Managed Public API profile: ' + file + '\nUse server validate to check its existing operator settings.\n');
    return;
  }
  const providers = json(env.AUTH_PROVIDERS, 'AUTH_PROVIDERS', []);
  if (!Array.isArray(providers)) throw Error('AUTH_PROVIDERS must be a JSON array.');
  let target = env.AGLIT_TARGET || 'local';
  if (target === 'cloudflare') {
    throw Error('Standalone Cloudflare Worker promotion has been retired. Choose a server target or deploy your Worker separately.');
  }
  let ingress = env.AGLIT_INGRESS || (target === 'local' ? 'loopback' : 'existing-https');
  let origin = env.AGLIT_APP_ORIGIN || (ingress === 'loopback' ? 'http://127.0.0.1:59090' : '');
  if (interactive()) {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    const question = async (label, fallback = '') =>
      (await terminal.question(label + (fallback ? ' [' + fallback + ']' : '') + ': ')).trim() || fallback;
    try {
      if (!['local', 'open-orange'].includes(target)) throw Error('Unsupported self-hosted server profile.');
      const previousStorage = env.AGLIT_SHARED_STORAGE || env.AGLIT_OPEN_ORANGE_CONFIG_FILE ? 'shared' : 'local';
      const storage = await question('Storage (local, shared)', previousStorage);
      if (!['local', 'shared'].includes(storage)) throw Error('Choose local or shared storage.');
      if (storage === 'local') {
        delete env.AGLIT_SHARED_STORAGE;
        delete env.AGLIT_OPEN_ORANGE_CONFIG_FILE;
      } else if (!env.AGLIT_OPEN_ORANGE_CONFIG_FILE) {
        const saved = json(env.AGLIT_SHARED_STORAGE, 'AGLIT_SHARED_STORAGE', {});
        const endpoint = await question('Shared storage HTTPS endpoint', saved?.endpoint);
        const namespace = await question('Shared storage namespace', saved?.namespace);
        const tokenFile = await question('Absolute path to the private storage token file', saved?.tokenFile);
        if (!endpoint || !namespace || !path.isAbsolute(tokenFile)) throw Error('Enter an endpoint, namespace, and absolute token file path.');
        env.AGLIT_SHARED_STORAGE = JSON.stringify({ ...saved, endpoint, namespace, tokenFile });
      }
      if (storage === 'shared') process.stdout.write('Provision the private storage endpoint and common installation identity before starting API hosts.\n');
      const supportsManagedTsidp = target === 'local' && storage === 'local';
      if (!supportsManagedTsidp) delete env.AGLIT_MANAGED_TSIDP;
      const detectedOrigin = tailscaleOrigin();
      const keepIngress = env.AGLIT_INGRESS && storage === previousStorage;
      const choices = ['tailscale', 'existing-https', 'loopback'];
      ingress = keepIngress && choices.includes(env.AGLIT_INGRESS) ? env.AGLIT_INGRESS
        : storage === 'shared' ? 'existing-https' : suggestedIngress(target);
      ingress = await question('Ingress (' + choices.join(', ') + ')', ingress);
      if (!choices.includes(ingress)) throw Error('Choose a supported ingress.');
      origin = keepIngress && env.AGLIT_INGRESS === ingress ? env.AGLIT_APP_ORIGIN || ''
        : ingress === 'tailscale' ? detectedOrigin : ingress === 'loopback' ? 'http://127.0.0.1:59090' : '';
      origin = await question('Origin users open', origin);
      if (ingress === 'tailscale') process.stdout.write('Tailscale ingress does not configure login. Configure Serve to forward this HTTPS origin to 127.0.0.1:59090; existing Serve routes are not changed.\n');
      {
        const options = json(env.AGLIT_SERVER_OPTIONS, 'AGLIT_SERVER_OPTIONS', {});
        if (!options || typeof options !== 'object' || Array.isArray(options)) throw Error('AGLIT_SERVER_OPTIONS must be a JSON object.');
        const routing = await question('Device routing (tailscale, public)', options.deviceTransport === 'public' ? 'public' : 'tailscale');
        if (!['tailscale', 'public'].includes(routing)) throw Error('Choose tailscale or public device routing.');
        options.deviceTransport = routing;
        if (routing === 'tailscale') {
          const domain = await question('Device tailnet DNS domain', options.tailscaleDomain || '');
          if (!/^[a-z0-9-]+[.]ts[.]net$/.test(domain)) throw Error('Use the registered device tailnet DNS domain.');
          options.tailscaleDomain = domain;
          delete options.deviceApiOrigin;
        } else {
          const template = await question('Device HTTPS origin template (include {deviceId})', options.deviceApiOrigin || '');
          let endpoint;
          try { endpoint = new URL(template.replaceAll('{deviceId}', 'device')); } catch { throw Error('Use an HTTPS device origin template.'); }
          if (!template.includes('{deviceId}') || endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/')
            throw Error('Use an HTTPS device origin template without credentials, query or path.');
          options.deviceApiOrigin = template;
          delete options.tailscaleDomain;
          delete options.tailscaleOrigins;
        }
        env.AGLIT_SERVER_OPTIONS = JSON.stringify(options);
      }
      if (target !== 'managed-release' && !json(env.AGLIT_SERVER_OPTIONS, 'AGLIT_SERVER_OPTIONS', {}).builtinAuth) {
        process.stdout.write('Set up one OIDC provider now; existing additional providers are preserved.\n');
        const id = await question('OIDC provider ID', providers[0]?.id || 'work');
        if (!/^[a-z][a-z0-9-]{0,47}$/.test(id)) throw Error('Use lowercase OIDC provider IDs.');
        const old = providers.find(provider => provider.id === id) || {};
        const preset = await question('OIDC preset (tsidp, google, custom)', env.AGLIT_MANAGED_TSIDP === id ? 'tsidp' : old.issuer === 'https://accounts.google.com' ? 'google' : old.issuer ? 'custom' : 'tsidp');
        if (!['google', 'tsidp', 'custom'].includes(preset)) throw Error('Choose google, tsidp, or custom.');
        if (preset === 'google') process.stdout.write('Google requires your registered Web OAuth client and secret. Register the callback printed below.\n');
        const identityMode = preset === 'tsidp' && supportsManagedTsidp
          ? await question('Tailscale identity (managed, existing)', 'managed') : 'existing';
        if (!['managed', 'existing'].includes(identityMode)) throw Error('Choose managed or existing Tailscale identity.');
        if (preset === 'tsidp') process.stdout.write('tsidp is experimental. Managed setup creates a dedicated private identity; existing setup uses your registered OIDC client. Tailnet policy is never changed automatically.\n');
        const provider = { ...old, id, type: 'oidc' };
        provider.displayName = await question(id + ' display name', old.displayName || (preset === 'google' ? 'Google' : preset === 'tsidp' ? 'Tailscale' : 'Work account'));
        if (identityMode === 'managed') {
          const client = await require('./server-tsidp.cjs').configure(file, origin, id);
          provider.issuer = client.issuer; provider.clientId = client.clientId;
          delete provider.clientSecretEnv; delete provider.tokenEndpointAuthMethod;
          provider.clientSecret = client.clientSecret;
          env.AGLIT_MANAGED_TSIDP = id;
        } else {
          provider.issuer = preset === 'google' ? 'https://accounts.google.com' : await question(id + ' issuer', old.issuer);
          provider.clientId = await question(id + ' client ID', old.clientId);
          if (env.AGLIT_MANAGED_TSIDP === id) delete env.AGLIT_MANAGED_TSIDP;
          if (old.issuer && provider.issuer !== old.issuer) {
            delete provider.clientSecretEnv; delete provider.tokenEndpointAuthMethod;
            provider.clientSecret = '';
          }
        }
        if (!provider.clientSecretEnv && provider.tokenEndpointAuthMethod !== 'none') provider.clientSecret ??= '';
        // Retire only this provider's unused previous secret binding. Keep shared bindings intact.
        if (old.clientSecretEnv && old.clientSecretEnv !== provider.clientSecretEnv &&
            !providers.some(other => other.id !== id && other.clientSecretEnv === old.clientSecretEnv)) {
          delete env[old.clientSecretEnv];
        }
        const index = providers.findIndex(provider => provider.id === id);
        if (index === -1) providers.push(provider);
        else providers[index] = provider;
      }
    } finally { terminal.close(); }
  } else if (exists) {
    process.stdout.write('Edit the existing private configuration at ' + file + '.\n');
    return;
  } else if (!providers.length && target !== 'managed-release') {
    providers.push({ id: 'work', type: 'oidc', displayName: 'Work', issuer: '', clientId: '', clientSecret: '' });
  }

  for (const key of ['AGLIT_TARGET', 'AGLIT_INGRESS', 'AGLIT_APP_ORIGIN', 'AGLIT_DEPLOYMENT', 'AUTH_PROVIDERS']) delete env[key];
  const content = envLine('AGLIT_TARGET', target) + envLine('AGLIT_INGRESS', ingress) +
    envLine('AGLIT_APP_ORIGIN', origin) + jsonLine('AUTH_PROVIDERS', providers) +
    Object.entries(env).map(([key, value]) => envLine(key, value)).join('');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = fs.mkdtempSync(path.join(path.dirname(file), '.setup-'));
  try {
    const next = path.join(temp, '.env');
    fs.writeFileSync(next, content, { flag: 'wx', mode: 0o600 });
    if (exists) fs.renameSync(next, file);
    else fs.linkSync(next, file);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  const needsSecret = providers.some(provider => provider.clientSecret === '' || provider.clientSecretEnv && !env[provider.clientSecretEnv]);
  process.stdout.write('Saved ' + file + (needsSecret ? '. Fill any blank OAuth secrets there.\n' : '. Login credentials configured.\n'));
  for (const provider of providers) if (origin) {
    process.stdout.write('OAuth callback for ' + provider.id + ': ' + origin + '/auth/providers/' + provider.id + '/callback\n');
  }
}

module.exports = { initialize, readProfile, interactive, suggestedIngress };
