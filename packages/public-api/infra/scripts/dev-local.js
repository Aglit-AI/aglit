#!/usr/bin/env node
'use strict';

/**
 * Local development script that runs all Cloudflare workers locally.
 *
 * Usage:
 *   node dev-local.js          # Local worker + local KV (default)
 *   node dev-local.js --local  # Same isolated local KV
 *   node dev-local.js --prod   # Production env files + production KV
 *
 * This script:
 * 1. Loads environment from .env.development (default) or .env.production (--prod)
 * 2. Starts multiple wrangler dev instances for each worker
 * 3. Assigns different ports to avoid conflicts
 * 4. Runs the worker locally so hosted console.aglit.app can reach the desktop
 *    remote-access origin. `pnpm run dev` uses the isolated dev runtime on 55218
 *    so publisher wake requests and the hosted viewer share a control plane.
 * 5. Default KV is local. `--prod` uses production KV bindings.
 */

const { spawn, spawnSync, execSync } = require('child_process');
const http = require('http');
const http2 = require('http2');
const net = require('net');
const path = require('path');
const fs = require('fs');
const { Console } = require('node:console');
const { createBoundedDevLogOutput } = require('./bounded-dev-log-output');
const console = new Console({
  stdout: createBoundedDevLogOutput(1),
  stderr: createBoundedDevLogOutput(2),
});
const { LocalViteImporterTracker } = require('./local-vite-importer-tracker');
const { reconcileLegacyLocalRouting } = require('./local-routing-env');
const { namespaceDesktopViteResponse } = require('./local-vite-response-namespace');
const { prepareLocalWorkerConfig } = require('./local-worker-config');
const {
  resolveViteCacheSurface,
  resolveChatDocumentShellPath,
} = require('./local-vite-worktree-routing');
const { proxyNamespacedViteHmr } = require('./local-vite-hmr-proxy');
const { bindHttpProxyLifecycle, bindUpgradeProxyLifecycle } = require('./local-proxy-lifecycle');
const { probeListener, noteWorkerProbe } = require('../../../../scripts/dev/listener-health');
const { assertLocalDevTlsCerts } = require('../../../../scripts/dev/local-aglit-dev-certs');
const {
  resolveDevRemoteAccessOrigin,
  reconcileInheritedPackagedOrigin,
  getDefaultDevUserDataPath,
  shouldUsePackagedDataOwner,
} = require('../../../desktop-app/scripts/dev-user-data');
const {
  readDevelopmentSquad,
  registerDevelopmentSquad,
  assertDevelopmentSquadForwardPortsAvailable,
  startDevelopmentSquadTransports,
} = require('./development-squad');
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const DEV_LOCK_DIR = path.join(REPO_ROOT, '.dev-locks');
const PUBLIC_API_DEV_LOCK_PATH = path.join(DEV_LOCK_DIR, 'public-api-dev.lock.json');
const PLATFORM_SUFFIX =
  process.platform === 'darwin'
    ? 'macos'
    : process.platform === 'win32'
      ? 'windows'
      : process.platform === 'linux'
        ? 'linux'
        : process.platform;
const RESET = '\x1b[0m';
const YELLOW = '\x1b[33m';
const GREEN = '\x1b[32m';
const CYAN = '\x1b[36m';

// Parse command line arguments
const args = process.argv.slice(2);
const isProdMode = args.includes('--prod') || args.includes('--remote');
const isolateLocalKv = !isProdMode;
const useRemoteKv = isProdMode;

// Load env before deriving any host/port constants used by the local proxy.
loadEnvironment();
if (!isProdMode) {
  reconcileLegacyLocalRouting(process.env, key =>
    readEnvValue(`.env.development.${PLATFORM_SUFFIX}`, key) ||
    readEnvValue('.env.development', key)
  );
}
if (
  reconcileInheritedPackagedOrigin(process.env, key => {
    return (
      readEnvValue(`.env.development.${PLATFORM_SUFFIX}`, key) ||
      readEnvValue('.env.development', key)
    );
  })
) {
  console.warn(
    `${YELLOW}Inherited remote-access origin conflicted with packaged development data. Using the development env file so local dev can start.${RESET}`
  );
}
warnIfEmailDeliveryUnavailable();
warnIfGmailDelegatedUserLooksLikeSenderAlias();

// Worker configurations - use production wrangler.toml files but with local/remote mode
// Each worker needs a unique port AND inspector port to avoid conflicts
function readOwnedDevPort(name, fallback) { const raw = process.env[name]; if (raw === undefined || raw === '') return fallback; if (!/^[0-9]+$/.test(raw)) throw new Error('Invalid development port: ' + name); const port = Number(raw); if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('Invalid development port: ' + name); return port; }
const WORKERS = [
  {
    name: 'public-api',
    config: 'wrangler.toml',
    port: Number.parseInt(
      process.env.AGLIT_LOCAL_PUBLIC_API_PORT || process.env.PUBLIC_API_PORT || '8787',
      10
    ),
    inspectorPort: readOwnedDevPort('AGLIT_LOCAL_PUBLIC_API_INSPECTOR_PORT', 9229),
    color: '\x1b[36m', // cyan
  },
  {
    name: 'subdomain-proxy',
    config: 'wrangler-subdomain-proxy.toml',
    port: readOwnedDevPort('AGLIT_LOCAL_SUBDOMAIN_UPSTREAM_PORT', 8789),
    inspectorPort: readOwnedDevPort('AGLIT_LOCAL_SUBDOMAIN_INSPECTOR_PORT', 9230),
    color: '\x1b[35m', // magenta
  },
];

const LOCAL_SUBDOMAIN_PROXY_PORT = Number.parseInt(
  process.env.AGLIT_LOCAL_SUBDOMAIN_PROXY_PORT || '8788',
  10
);
const LOCAL_SUBDOMAIN_UPSTREAM_PORT = readOwnedDevPort('AGLIT_LOCAL_SUBDOMAIN_UPSTREAM_PORT', 8789);
const LOCAL_PUBLIC_API_PORT = Number.parseInt(
  process.env.AGLIT_LOCAL_PUBLIC_API_PORT || process.env.PUBLIC_API_PORT || '8787',
  10
);
const LOCAL_APP_VITE_PORT = Number.parseInt(
  process.env.AGLIT_LOCAL_APP_VITE_PORT || process.env.VITE_APP_PORT || '6173',
  10
);
const LOCAL_DESKTOP_VITE_PORT = Number.parseInt(
  process.env.AGLIT_LOCAL_DESKTOP_VITE_PORT || '5174',
  10
);
const LOCAL_DESKTOP_RUNTIME_PORT = Number.parseInt(
  process.env.AGLIT_LOCAL_DESKTOP_RUNTIME_PORT ||
    process.env.SERVER_PORT ||
    process.env.PORT ||
    '49217',
  10
);
const LOCAL_REMOTE_ACCESS_ORIGIN = resolveDevRemoteAccessOrigin(process.env);
const localRemoteAccessUrl = new URL(LOCAL_REMOTE_ACCESS_ORIGIN);
const LOCAL_REMOTE_ACCESS_PORT = Number.parseInt(
  localRemoteAccessUrl.port || (localRemoteAccessUrl.protocol === 'https:' ? '443' : '80'),
  10
);
// Bind the local transport override to its installed managed key. Other device aliases
// must retain their own registered transport; a hostname alone never selects localhost.
function resolveLocalRemoteAccessDeviceId() {
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(localRemoteAccessUrl.hostname)) return '';
  const os = require('os');
  const crypto = require('crypto');
  const support =
    process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support')
      : process.platform === 'win32'
        ? process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
        : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  // Shared transport reads the packaged owner's identity only; development state
  // stays isolated. The installed public key must still match one registry entry.
  const userData = shouldUsePackagedDataOwner(process.env)
    ? getDefaultDevUserDataPath().replace(/Aglit AI \(Dev\)$/, 'Aglit AI')
    : process.env.AGLIT_USER_DATA_PATH || path.join(support, 'Aglit AI (Dev)');
  try {
    const installed = crypto
      .createPublicKey(fs.readFileSync(path.join(userData, 'app-rsa-key.pem')))
      .export({ format: 'der', type: 'spki' });
    const registry = JSON.parse(
      fs.readFileSync(
        path.join(REPO_ROOT, 'packages/pipeline-app/data/managed-device-registry.json'),
        'utf8'
      )
    );
    const matches = registry.filter(
      entry =>
        entry.remoteAccess?.enabled !== false &&
        entry.deviceIdentity?.publicKey &&
        crypto
          .createPublicKey(entry.deviceIdentity.publicKey)
          .export({ format: 'der', type: 'spki' })
          .equals(installed)
    );
    return matches.length === 1 ? matches[0].deviceId : '';
  } catch {
    return '';
  }
}
const LOCAL_REMOTE_ACCESS_DEVICE_ID = resolveLocalRemoteAccessDeviceId();
const developmentSquadRegistry = process.env.AGLIT_DEV_SQUAD_CONFIG
  ? JSON.parse(
      fs.readFileSync(
        path.join(REPO_ROOT, 'packages/pipeline-app/data/managed-device-registry.json'),
        'utf8'
      )
    )
  : null;
if (isProdMode && developmentSquadRegistry) {
  throw new Error('Development Squad cannot use production KV');
}
const developmentSquad = readDevelopmentSquad(
  process.env.AGLIT_DEV_SQUAD_CONFIG,
  developmentSquadRegistry,
  LOCAL_REMOTE_ACCESS_DEVICE_ID
);
if (
  developmentSquad &&
  developmentSquad.devices.find(target => target.deviceId === LOCAL_REMOTE_ACCESS_DEVICE_ID)
    ?.origin !== LOCAL_REMOTE_ACCESS_ORIGIN
) {
  throw new Error('Development Squad coordinator origin must match its isolated local runtime');
}
const LOCAL_DEV_BIND_HOST =
  process.env.AGLIT_LOCAL_DEV_BIND_HOST ||
  process.env.PUBLIC_API_LISTEN_IP ||
  process.env.PUBLIC_API_IP ||
  process.env.PUBLIC_API_HOST ||
  '127.0.0.1';
const DEBUG_LOCAL_SUBDOMAIN_PROXY = process.env.AGLIT_DEBUG_LOCAL_SUBDOMAIN_PROXY === '1';
const logLocalSubdomainProxy = (...args) => {
  if (DEBUG_LOCAL_SUBDOMAIN_PROXY) {
    console.log(...args);
  }
};
const PUBLIC_API_PACKAGE_ROOT = path.resolve(__dirname, '..', '..');

// Secrets loaded into a permission-restricted Wrangler env file. Putting their values in
// `--var` arguments exposes them through the OS process table.
const SECRET_VARS = [
  'AGLIT_EMAIL_LOGIN_SIGNING_KEY',
  'SESSION_HMAC_SECRET',
  'AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY',
  'GOOGLE_CLIENT_SECRET',
  'GOOGLE_LOGIN_CLIENT_SECRET',
  'GOOGLE_GMAIL_SEND_CLIENT_SECRET',
  'GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_JSON',
  'GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_CLIENT_EMAIL',
  'GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_PRIVATE_KEY',
  'GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL',
  'GOOGLE_OAUTH_REFRESH_TOKEN',
  'GOOGLE_OAUTH_ACCESS_TOKEN',
  'FACEBOOK_APP_SECRET',
  'FACEBOOK_LOGIN_APP_SECRET',
  'X_CONSUMER_SECRET',
  'X_CLIENT_SECRET',
  'MICROSOFT_LOGIN_CLIENT_SECRET',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'CLOUDFLARE_REALTIME_APP_ID',
  'CLOUDFLARE_REALTIME_API_TOKEN',
  'CLOUDFLARE_TUNNEL_MANAGEMENT_API_TOKEN',
  'AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN',
  'AGLIT_DATADOG_API_KEY',
  'APNS_KEY',
  'APNS_KEY_ID',
  'APNS_TEAM_ID',
  'APPLE_BUNDLE_ID', // Consolidated: used for both Sign In and APNs
  'APPLE_PRIVATE_KEY', // Sign In with Apple private key
];

// Non-secret vars to load from .env.development (override wrangler.toml values)
const ENV_OVERRIDES = [
  // OAuth client can differ between dev/prod (localhost redirect URIs).
  'GOOGLE_CLIENT_ID',
  'GOOGLE_LOGIN_CLIENT_ID',
  'GOOGLE_LOGIN_IOS_CLIENT_ID',
  'GOOGLE_LOGIN_ANDROID_CLIENT_ID',
  'GOOGLE_GMAIL_SEND_CLIENT_ID',
  'GOOGLE_GMAIL_SEND_FROM_EMAIL',
  'FACEBOOK_APP_ID',
  'FACEBOOK_LOGIN_APP_ID',
  'X_CONSUMER_KEY',
  'X_CLIENT_ID',
  'MICROSOFT_LOGIN_CLIENT_ID',
  'MICROSOFT_TENANT_ID',
  'APPLE_CLIENT_ID',
  'APPLE_TEAM_ID',
  'APPLE_KEY_ID',
  'AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY',
  'AGLIT_DATADOG_FORCE_ENABLE',
  'AGLIT_DATADOG_LOGS_ENABLED',
  'AGLIT_DATADOG_METRICS_ENABLED',
  'AGLIT_DATADOG_SITE',
  'AGLIT_DATADOG_SERVICE',
  'AGLIT_DATADOG_ENV',
  'CLOUDFLARE_ZONE_ID',
  'AGLIT_CLOUDFLARE_TURN_KEY_ID',
  'AGLIT_CLOUDFLARE_TURN_TTL_SECONDS',
  'AGLIT_APP_REVIEW_LOGIN_EMAILS',
  'AGLIT_APP_REVIEW_LOGIN_CODE',
  'DEV_PUBLISHER_CALLBACK_ORIGIN',
  'STRIPE_PRO_PRICE_ID',
  'STRIPE_BUSINESS_PRICE_ID',
  'STRIPE_ENTERPRISE_PRICE_ID',
];

// Non-secret vars to override for local dev (hardcoded values)
const LOCAL_OVERRIDES = {
  ENVIRONMENT: 'development',
  LOG_LEVEL: process.env.AGLIT_DEV_VERBOSE_LOGS === '1' ? 'debug' : 'warn',
  AGLIT_DEV_WITH_PUBLIC_API: isProdMode ? process.env.AGLIT_DEV_WITH_PUBLIC_API || '0' : '1',
  DOMAIN_NAME: 'aglit.ai',
  REMOTE_DEMO_DOMAIN_ROOT:
    process.env.REMOTE_DEMO_DOMAIN_ROOT || process.env.AGLIT_LOCAL_DEV_DOMAIN_ROOT || 'aglit.app',
  AGLIT_DEVICE_API_ORIGIN:
    process.env.AGLIT_DEVICE_API_ORIGIN ||
    `https://{deviceId}-api.${process.env.REMOTE_DEMO_DOMAIN_ROOT || process.env.AGLIT_LOCAL_DEV_DOMAIN_ROOT || 'aglit.app'}`,
  AGLIT_APP_ORIGIN:
    process.env.AGLIT_APP_ORIGIN ||
    process.env.AGLIT_LOCAL_APP_PUBLIC_ORIGIN ||
    `https://${process.env.AGLIT_LOCAL_APP_HOSTNAME || 'console.aglit.app'}`,
  MODEL_WORKER_BASE_URL: process.env.MODEL_WORKER_BASE_URL || 'https://mike.tailnet.ts.net',
  DEV_APP_HOST: `localhost:${process.env.AGLIT_LOCAL_PUBLIC_API_PORT || process.env.PUBLIC_API_PORT || '8787'}`,
  DEV_ALLOWED_ORIGINS:
    process.env.DEV_ALLOWED_ORIGINS ||
    [
      `http://localhost:${process.env.AGLIT_LOCAL_PUBLIC_API_PORT || process.env.PUBLIC_API_PORT || '8787'}`,
      `http://localhost:${process.env.AGLIT_LOCAL_WEB_VITE_PORT || process.env.VITE_WEB_APP_PORT || '5173'}`,
      `http://localhost:${process.env.AGLIT_LOCAL_APP_VITE_PORT || process.env.VITE_APP_PORT || '6173'}`,
      `http://${process.env.AGLIT_LOCAL_APP_HOSTNAME || 'console.aglit.app'}:${process.env.AGLIT_LOCAL_APP_VITE_PORT || process.env.VITE_APP_PORT || '6173'}`,
      `https://${process.env.AGLIT_LOCAL_APP_HOSTNAME || 'console.aglit.app'}`,
      `https://${process.env.AGLIT_LOCAL_APP_HOSTNAME || 'console.aglit.app'}:${process.env.AGLIT_LOCAL_SUBDOMAIN_PROXY_PORT || '8788'}`,
      'https://console.aglit.test',
      `http://app.localhost:${process.env.AGLIT_LOCAL_SUBDOMAIN_PROXY_PORT || '8788'}`,
      `https://app.localhost:${process.env.AGLIT_LOCAL_SUBDOMAIN_PROXY_PORT || '8788'}`,
      'http://localhost:5173',
      `http://localhost:${process.env.VITE_DESKTOP_APP_PORT || process.env.AGLIT_LOCAL_DESKTOP_VITE_PORT || '5174'}`,
      'http://localhost:8081',
      `http://127.0.0.1:${process.env.VITE_DESKTOP_APP_PORT || process.env.AGLIT_LOCAL_DESKTOP_VITE_PORT || '5174'}`,
      `http://127.0.0.1:${process.env.AGLIT_LOCAL_PUBLIC_API_PORT || process.env.PUBLIC_API_PORT || '8787'}`,
      'http://localhost:49117',
      'http://localhost:49118',
      'http://localhost:49119',
    ].join(','),
  // Scoped remote pages use the desktop UI bundle while Electron remains only the capture/control
  // bridge. The app-host proxy separately keeps root/login/OAuth pages on the web Vite surface.
  DEV_VITE_SERVER_URL:
    process.env.DEV_VITE_SERVER_URL ||
    `http://127.0.0.1:${process.env.VITE_DESKTOP_APP_PORT || process.env.AGLIT_LOCAL_DESKTOP_VITE_PORT || '5174'}`,
  DEV_SUBDOMAIN_PROXY_PORT: String(LOCAL_SUBDOMAIN_PROXY_PORT),
  DEV_SUBDOMAIN_PROXY_UPSTREAM_ORIGIN: `http://127.0.0.1:${LOCAL_SUBDOMAIN_UPSTREAM_PORT}`,
  DEV_PUBLISHER_CALLBACK_ORIGIN:
    process.env.DEV_PUBLISHER_CALLBACK_ORIGIN ||
    process.env.AGLIT_APP_ORIGIN ||
    process.env.AGLIT_LOCAL_APP_PUBLIC_ORIGIN ||
    `https://${process.env.AGLIT_LOCAL_APP_HOSTNAME || 'console.aglit.app'}`,
  DEV_REMOTE_ACCESS_ORIGIN: LOCAL_REMOTE_ACCESS_ORIGIN,
  DEV_REMOTE_ACCESS_DEVICE_ID: LOCAL_REMOTE_ACCESS_DEVICE_ID,
  DEV_ISOLATED_SQUAD: developmentSquad ? '1' : '0',
  REMOTE_ACCESS_SERVER_PORT: String(LOCAL_REMOTE_ACCESS_PORT),
  APNS_USE_SANDBOX: 'true', // Use sandbox APNs for iOS simulator
};

function hasGmailServiceAccountDeliveryConfig() {
  const hasJson = Boolean(process.env.GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_JSON);
  const hasSplitCredentials = Boolean(
    process.env.GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_CLIENT_EMAIL &&
    process.env.GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_PRIVATE_KEY
  );
  return (
    Boolean(process.env.GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL) && (hasJson || hasSplitCredentials)
  );
}

function warnIfGmailDelegatedUserLooksLikeSenderAlias() {
  if (isProdMode || !hasGmailServiceAccountDeliveryConfig()) {
    return;
  }

  const delegatedUserEmail = String(process.env.GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL || '')
    .trim()
    .toLowerCase();
  const fromEmail = String(process.env.GOOGLE_GMAIL_SEND_FROM_EMAIL || '')
    .trim()
    .toLowerCase();
  if (!delegatedUserEmail || delegatedUserEmail !== fromEmail) {
    return;
  }

  const delegatedLocalPart = delegatedUserEmail.split('@')[0];
  if (delegatedLocalPart !== 'no-reply' && delegatedLocalPart !== 'noreply') {
    return;
  }

  console.warn(
    [
      YELLOW + 'Gmail service-account delegated user looks like a sender alias.' + RESET,
      '   GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL must be an actual Google Workspace mailbox',
      '   authorized for domain-wide delegation. Keep no-reply in GOOGLE_GMAIL_SEND_FROM_EMAIL',
      '   only when that mailbox has no-reply configured as a Gmail send-as alias.',
    ].join(String.fromCharCode(10))
  );
}

function warnIfEmailDeliveryUnavailable() {
  if (isProdMode) {
    return;
  }
  if (hasGmailServiceAccountDeliveryConfig()) {
    return;
  }

  console.warn(
    [
      `${YELLOW}⚠️  Local email-code delivery is not configured for Gmail service-account sending.${RESET}`,
      '   Required: GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL plus either',
      '   GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_JSON or both',
      '   GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_CLIENT_EMAIL and GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_PRIVATE_KEY.',
      '   Without these, POST /auth/email/request-code will return email_login_delivery_unavailable.',
      '   Use `pnpm --filter @aglit-ai/public-api run dev:prod` when you need local code with remote service-account secrets.',
    ].join('\n')
  );
}
const STABLE_REMOTE_ACCESS_DIST_DIR = 'remote-access-dist';
const DEV_REMOTE_ACCESS_DIST_DIR = 'remote-access-dev-dist';
const DEFAULT_LOCAL_APP_HOST = process.env.AGLIT_LOCAL_APP_HOSTNAME || 'console.aglit.app';
const LOCAL_APP_PUBLIC_PROTOCOL =
  DEFAULT_LOCAL_APP_HOST.endsWith('.aglit.test') ||
  DEFAULT_LOCAL_APP_HOST === 'aglit.test' ||
  DEFAULT_LOCAL_APP_HOST.endsWith('.aglit.app') ||
  DEFAULT_LOCAL_APP_HOST === 'aglit.app' ||
  DEFAULT_LOCAL_APP_HOST.endsWith('.aglit.dev') ||
  DEFAULT_LOCAL_APP_HOST === 'aglit.dev'
    ? 'https'
    : 'http';

function configuredLocalDomainRoot() {
  return String(
    process.env.AGLIT_LOCAL_DEV_DOMAIN_ROOT || process.env.REMOTE_DEMO_DOMAIN_ROOT || 'aglit.app'
  )
    .trim()
    .toLowerCase();
}

function isLoopbackHost(hostname) {
  const normalized = String(hostname || '')
    .trim()
    .toLowerCase();
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '[::1]'
  );
}

function resolveLocalProxyForwardedHost(requestHost) {
  const normalizedHost = String(requestHost || '').trim();
  if (!normalizedHost) {
    return `${DEFAULT_LOCAL_APP_HOST}:${LOCAL_SUBDOMAIN_PROXY_PORT}`;
  }

  const [hostnamePart, portPart] = normalizedHost.split(':');
  if (isLoopbackHost(hostnamePart)) {
    const effectivePort = portPart && portPart.trim().length > 0 ? portPart.trim() : '8788';
    return `${DEFAULT_LOCAL_APP_HOST}:${effectivePort}`;
  }

  return normalizedHost;
}

function configuredDeviceApiHostSuffix() {
  const template = String(
    process.env.AGLIT_DEVICE_API_ORIGIN ||
      `https://{deviceId}-api.${process.env.REMOTE_DEMO_DOMAIN_ROOT || process.env.AGLIT_LOCAL_DEV_DOMAIN_ROOT || 'aglit.app'}`
  );
  const token = '{deviceId}';
  const host = template
    .replace(/^https?:\/\//i, '')
    .split('/')[0]
    .toLowerCase();
  const tokenAt = host.indexOf(token);
  if (tokenAt < 0) {
    return '';
  }
  return host.slice(tokenAt + token.length).replace(/:\d+$/, '');
}

function isLocalDeviceApiHostname(hostname) {
  const normalized = String(hostname || '')
    .trim()
    .toLowerCase();
  const configuredSuffix = configuredDeviceApiHostSuffix();
  return (
    normalized.endsWith('-api.localhost') ||
    normalized.endsWith('-api.aglit.test') ||
    (configuredSuffix.length > 1 &&
      normalized.endsWith(configuredSuffix) &&
      normalized.length > configuredSuffix.length)
  );
}

function isLocalAppProxyHostname(hostname) {
  const normalized = String(hostname || '')
    .trim()
    .toLowerCase();
  const configured = String(DEFAULT_LOCAL_APP_HOST || '')
    .trim()
    .toLowerCase();
  return (
    normalized === configured ||
    normalized === 'app.localhost' ||
    normalized === 'console.aglit.app' ||
    normalized === 'console.aglit.test' ||
    normalized === `console.${configuredLocalDomainRoot()}`
  );
}

const LOCAL_DEVICE_API_CORS_ALLOW_HEADERS = [
  'authorization',
  'content-type',
  'cookie',
  'x-aglit-agent-id',
  'x-aglit-chat-device-id',
  'x-aglit-client-instance-id',
  'x-aglit-device-id',
  'x-aglit-encrypted',
  'x-aglit-public-chat-session',
  'x-aglit-remote-session',
  'x-aglit-request-nonce',
  'x-aglit-request-signature',
  'x-aglit-user-email',
  'x-aglit-workspace-id',
  'x-csrf-token',
].join(', ');

function isAllowedLocalDeviceApiCorsOrigin(origin) {
  if (!origin) {
    return false;
  }
  try {
    const parsed = new URL(origin);
    const hostname = parsed.hostname.toLowerCase();
    return (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname.endsWith('.localhost') ||
      hostname === 'console.aglit.ai' ||
      hostname.endsWith('.aglit.ai') ||
      hostname === 'console.aglit.test' ||
      hostname.endsWith('.aglit.test') ||
      hostname === configuredLocalDomainRoot() ||
      hostname.endsWith(`.${configuredLocalDomainRoot()}`)
    );
  } catch {
    return false;
  }
}

function buildLocalDeviceApiCorsHeaders(origin) {
  if (!isAllowedLocalDeviceApiCorsOrigin(origin)) {
    return {};
  }
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'access-control-allow-headers': LOCAL_DEVICE_API_CORS_ALLOW_HEADERS,
    'access-control-allow-credentials': 'true',
    'access-control-expose-headers':
      'content-type, x-aglit-encrypted, x-aglit-server-encryption-key, x-aglit-proxied-origin',
    'access-control-max-age': '86400',
    vary: 'Origin',
  };
}

const LOCAL_PUBLIC_API_PREFIXES = [
  '/api',
  '/auth',
  '/employees',
  '/remote-access',
  '/workspace-branding',
];
const LOCAL_PUBLIC_API_EXACT_PATHS = new Set([
  '/remote-access/api/session/sync',
  '/users/me/devices',
  '/companies/me/roles',
  '/company/roles',
]);
const LOCAL_DESKTOP_RUNTIME_PREFIXES = [
  '/system',
  '/desktop-sessions',
  '/chats',
  '/session-assets',
  '/session-live-streams',
  '/tool-providers',
  '/gemini',
  '/terminal/sessions',
  '/performance',
  '/skills',
  '/public',
  '/remote-user-access',
  '/me/push',
  '/oauth',
  '/subscriptions',
];
const LOCAL_DESKTOP_RUNTIME_EXACT_PATHS = new Set(['/users/refresh-token']);
const LOCAL_WORKSPACE_PROXY_PREFIXES = ['/workspaces', '/remote-access'];
const LOCAL_APP_VITE_PREFIXES = [
  '/@vite',
  '/@react-refresh',
  '/@vite-plugin-checker-runtime',
  '/@fs',
  '/@id',
  '/src',
  '/shared',
  '/node_modules',
  '/.cache/vite',
  '/assets',
];
const LOCAL_APP_VITE_HMR_PATH = '/__vite_hmr_app';
const LOCAL_DESKTOP_VITE_HMR_PATH = '/__vite_hmr_desktop';

function isAppViteHmrPath(pathname) {
  const normalizedPathname = normalizeProxyPathname(pathname);
  return (
    normalizedPathname === LOCAL_APP_VITE_HMR_PATH ||
    normalizedPathname.startsWith(`${LOCAL_APP_VITE_HMR_PATH}/`)
  );
}

function isDesktopViteHmrPath(pathname) {
  const normalizedPathname = normalizeProxyPathname(pathname);
  return (
    normalizedPathname === LOCAL_DESKTOP_VITE_HMR_PATH ||
    normalizedPathname.startsWith(`${LOCAL_DESKTOP_VITE_HMR_PATH}/`)
  );
}
const LOCAL_REMOTE_SURFACE_ROOT_ASSET_PATHS = new Set([
  '/favicon.png',
  '/logo-icon.png',
  '/aglit-splash-screen.mp4',
  '/startup-triangle-overlay-vertical.svg',
  '/startup-bootstrap.js',
  '/oauth-callback-bridge.js',
]);
const isRemoteSurfaceRootAssetPath = pathname =>
  LOCAL_REMOTE_SURFACE_ROOT_ASSET_PATHS.has(pathname) || pathname.startsWith('/models/');

function getRemotePrefixedViteAssetPath(pathname) {
  const normalizedPathname = normalizeProxyPathname(pathname);
  const remotePrefixes = ['/remote-access', '/employees'];
  for (const remotePrefix of remotePrefixes) {
    if (normalizedPathname === remotePrefix || !normalizedPathname.startsWith(`${remotePrefix}/`)) {
      continue;
    }
    const nestedPath = normalizedPathname.slice(remotePrefix.length) || '/';
    // `/remote-access/assets/*` and `/employees/assets/*` are hashed files from
    // the bundled remote shell. They must stay on the Public API/static-asset
    // path; rewriting them to Vite's `/assets/*` returns the SPA HTML fallback
    // and prevents the real remote UI from mounting.
    if (nestedPath.startsWith('/assets/')) {
      return null;
    }
    // desktop-app/api/src is served by Vite at /api/src. That is source, not the public API.
    if (nestedPath === '/api/src' || nestedPath.startsWith('/api/src/')) {
      return nestedPath;
    }
    if (
      pathMatchesPrefix(nestedPath, LOCAL_APP_VITE_PREFIXES) ||
      isDesktopViteDepPath(nestedPath) ||
      isRemoteSurfaceRootAssetPath(nestedPath)
    ) {
      return nestedPath;
    }
  }
  return null;
}

function normalizeProxyPathname(pathname) {
  return typeof pathname === 'string' && pathname.length > 0 ? pathname : '/';
}

function getLocalRemoteAccessStaticFilePath(pathname) {
  const normalizedPathname = normalizeProxyPathname(pathname);
  let relativePath = null;
  if (normalizedPathname.startsWith('/remote-access/assets/')) {
    relativePath = normalizedPathname.slice('/remote-access/'.length);
  } else if (normalizedPathname.startsWith('/employees/assets/')) {
    relativePath = normalizedPathname.slice('/employees/'.length);
  } else if (normalizedPathname.startsWith('/assets/')) {
    relativePath = normalizedPathname.slice(1);
  } else if (isRemoteSurfaceRootAssetPath(normalizedPathname)) {
    relativePath = normalizedPathname.slice(1);
  }
  if (!relativePath) {
    return null;
  }
  const distDir = path.join(PUBLIC_API_PACKAGE_ROOT, resolveRemoteAccessAssetsDir());
  const resolvedPath = path.resolve(distDir, relativePath);
  const normalizedDistDir = `${path.resolve(distDir)}${path.sep}`;
  if (!resolvedPath.startsWith(normalizedDistDir)) {
    return null;
  }
  return resolvedPath;
}

function getStaticContentType(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  switch (extension) {
    case '.js':
      return 'application/javascript; charset=UTF-8';
    case '.css':
      return 'text/css; charset=UTF-8';
    case '.json':
      return 'application/json; charset=UTF-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.ico':
      return 'image/x-icon';
    case '.woff':
      return 'font/woff';
    case '.woff2':
      return 'font/woff2';
    case '.ttf':
      return 'font/ttf';
    case '.mp4':
      return 'video/mp4';
    default:
      return 'application/octet-stream';
  }
}

function tryServeLocalRemoteAccessStaticAsset(req, res, requestPathname) {
  const filePath = getLocalRemoteAccessStaticFilePath(requestPathname);
  if (!filePath) {
    return false;
  }
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    res.writeHead(404, {
      'Content-Type': 'text/plain; charset=UTF-8',
      'Cache-Control': 'no-store',
    });
    res.end(`Remote access asset not found: ${requestPathname}`);
    return true;
  }
  const contentType = getStaticContentType(filePath);
  const size = fs.statSync(filePath).size;
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'Content-Length': size,
  });
  if (String(req.method || 'GET').toUpperCase() === 'HEAD') {
    res.end();
    return true;
  }
  fs.createReadStream(filePath).pipe(res);
  return true;
}

function getLocalClientHint(rawUrl, headers = {}) {
  const mobileHeaderCandidates = [
    headers['x-aglit-mobile-client'],
    headers['X-Aglit-Mobile-Client'],
  ];
  for (const candidate of mobileHeaderCandidates) {
    if (typeof candidate === 'string' && candidate.trim() === '1') {
      return 'mobile';
    }
    if (
      Array.isArray(candidate) &&
      candidate.some(value => typeof value === 'string' && value.trim() === '1')
    ) {
      return 'mobile';
    }
  }
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl, 'http://localhost');
    const clientHint = parsed.searchParams.get('client');
    return typeof clientHint === 'string' && clientHint.trim().length > 0
      ? clientHint.trim().toLowerCase()
      : null;
  } catch {
    return null;
  }
}

function pathMatchesPrefix(pathname, prefixes) {
  const normalizedPathname = normalizeProxyPathname(pathname);
  return prefixes.some(
    prefix => normalizedPathname === prefix || normalizedPathname.startsWith(`${prefix}/`)
  );
}

const localDesktopViteImporters = new LocalViteImporterTracker();

function rememberLocalDesktopViteImporter(urlLike) {
  localDesktopViteImporters.remember(urlLike);
}

function forgetLocalDesktopViteImporter(urlLike) {
  localDesktopViteImporters.forget(urlLike);
}

function isKnownLocalDesktopViteImporter(urlLike) {
  return localDesktopViteImporters.has(urlLike);
}

function isWebAppViteDepPath(pathname) {
  return (
    normalizeProxyPathname(pathname).startsWith('/node_modules/.vite-web-app/') ||
    ['app', 'web'].includes(resolveViteCacheSurface(pathname))
  );
}

function isDesktopViteDepPath(pathname) {
  return (
    normalizeProxyPathname(pathname).startsWith('/node_modules/.vite-desktop/') ||
    resolveViteCacheSurface(pathname) === 'desktop'
  );
}

function isRemoteSurfaceReferrer(referrer) {
  if (typeof referrer !== 'string' || referrer.trim().length === 0) {
    return false;
  }
  try {
    const url = new URL(referrer);
    const pathname = normalizeProxyPathname(url.pathname);
    return (
      pathname === '/chats' ||
      pathname.startsWith('/chats/') ||
      pathname.startsWith('/employees/') ||
      pathname.startsWith('/remote-access/') ||
      isKnownLocalDesktopViteImporter(url.href)
    );
  } catch {
    return false;
  }
}

function isRemoteSurfaceLoginHandoff(rawUrl) {
  try {
    const parsed = new URL(rawUrl || '/', 'http://localhost');
    if (normalizeProxyPathname(parsed.pathname) !== '/') return false;
    const redirectTo = parsed.searchParams.get('redirectTo');
    if (!redirectTo) return false;
    const targetPath = normalizeProxyPathname(
      new URL(redirectTo, 'https://console.aglit.app').pathname
    );
    return (
      targetPath === '/employees' ||
      targetPath.startsWith('/employees/') ||
      targetPath === '/remote-access' ||
      targetPath.startsWith('/remote-access/')
    );
  } catch {
    return false;
  }
}

function resolveLocalAppHostUpstream(pathname, headers = {}, rawUrl = pathname, method = 'GET') {
  const normalizedPathname = normalizeProxyPathname(pathname);
  const referrer =
    typeof headers.referer === 'string'
      ? headers.referer
      : typeof headers.referrer === 'string'
        ? headers.referrer
        : '';
  const remoteSurfaceReferrer = isRemoteSurfaceReferrer(referrer);
  const remotePrefixedViteAssetPath = getRemotePrefixedViteAssetPath(normalizedPathname);
  const desktopViteTarget = () => {
    rememberLocalDesktopViteImporter(rawUrl);
    return { host: '127.0.0.1', port: LOCAL_DESKTOP_VITE_PORT };
  };
  const appViteTarget = () => {
    // `/src/main.tsx` is the entry for both the public app and the remote desktop
    // UI on console.aglit.app. Remembering it after a /devices/ visit would otherwise
    // send the login page's child modules (react, fetchWithAuth.ts) to desktop Vite.
    forgetLocalDesktopViteImporter(rawUrl);
    return { host: '127.0.0.1', port: LOCAL_APP_VITE_PORT };
  };
  const acceptsHtml = String(headers.accept || '')
    .toLowerCase()
    .includes('text/html');
  const isDocumentNavigation =
    String(headers['sec-fetch-dest'] || '').toLowerCase() === 'document' || acceptsHtml;
  const entryParams = new URL(rawUrl || '/', 'http://localhost').searchParams;
  // Employee and remote-access handoffs stay on the remote shell. A root
  // login URL is the web home, which is where Google and Apple are chosen.
  if (normalizedPathname === '/' && isRemoteSurfaceLoginHandoff(rawUrl)) {
    return { host: '127.0.0.1', port: LOCAL_PUBLIC_API_PORT };
  }
  if (
    normalizedPathname === '/' &&
    entryParams.get('login') !== '1' &&
    !entryParams.has('redirectTo') &&
    !entryParams.has('code') &&
    !entryParams.has('state')
  ) {
    return { host: '127.0.0.1', port: LOCAL_PUBLIC_API_PORT };
  }

  // Google returns GET /oauth/callback to the app UI. Apple form_posts to
  // /auth/apple/callback, which the Public API worker converts into a GET redirect.
  if (
    normalizedPathname === '/auth/apple/callback' &&
    String(method || 'GET').toUpperCase() === 'POST'
  ) {
    return { host: '127.0.0.1', port: LOCAL_PUBLIC_API_PORT };
  }
  if (normalizedPathname === '/oauth/callback' || normalizedPathname === '/auth/apple/callback') {
    return appViteTarget();
  }

  if (isDesktopViteHmrPath(normalizedPathname)) {
    return desktopViteTarget();
  }
  if (isAppViteHmrPath(normalizedPathname)) {
    return appViteTarget();
  }

  if (
    isWebAppViteDepPath(normalizedPathname) ||
    isWebAppViteDepPath(remotePrefixedViteAssetPath || '')
  ) {
    return appViteTarget();
  }
  if (
    isDesktopViteDepPath(normalizedPathname) ||
    isDesktopViteDepPath(remotePrefixedViteAssetPath || '')
  ) {
    return desktopViteTarget();
  }

  if (remotePrefixedViteAssetPath) {
    return desktopViteTarget();
  }

  // packages/desktop-app/api/src is a Vite module path. The public /api prefix
  // must not swallow it, or the remote shell cannot import those previews.
  if (normalizedPathname === '/api/src' || normalizedPathname.startsWith('/api/src/')) {
    return desktopViteTarget();
  }

  if (
    normalizedPathname === '/remote-access' ||
    normalizedPathname.startsWith('/remote-access/') ||
    normalizedPathname === '/employees' ||
    normalizedPathname.startsWith('/employees/')
  ) {
    // Page entry must cross the same authentication/scope boundary as production.
    // The worker serves the local Vite shell only after authorizing the request;
    // sending document GETs directly to Vite bypasses that boundary entirely.
    return { host: '127.0.0.1', port: LOCAL_PUBLIC_API_PORT };
  }

  if (isExplicitDesktopViteRequest(normalizedPathname)) {
    return remoteSurfaceReferrer ? desktopViteTarget() : appViteTarget();
  }

  if (normalizedPathname.startsWith('/remote-access/api/')) {
    return { host: '127.0.0.1', port: LOCAL_PUBLIC_API_PORT };
  }

  if (
    LOCAL_PUBLIC_API_EXACT_PATHS.has(normalizedPathname) ||
    pathMatchesPrefix(normalizedPathname, LOCAL_PUBLIC_API_PREFIXES)
  ) {
    return { host: '127.0.0.1', port: LOCAL_PUBLIC_API_PORT };
  }

  if (resolveChatDocumentShellPath(rawUrl, headers, method)) {
    return { host: '127.0.0.1', port: LOCAL_PUBLIC_API_PORT };
  }

  if (
    LOCAL_DESKTOP_RUNTIME_EXACT_PATHS.has(normalizedPathname) ||
    pathMatchesPrefix(normalizedPathname, LOCAL_DESKTOP_RUNTIME_PREFIXES)
  ) {
    return { host: 'localhost', port: LOCAL_DESKTOP_RUNTIME_PORT };
  }

  if (pathMatchesPrefix(normalizedPathname, LOCAL_WORKSPACE_PROXY_PREFIXES)) {
    return { host: '127.0.0.1', port: LOCAL_SUBDOMAIN_UPSTREAM_PORT };
  }

  if (
    pathMatchesPrefix(normalizedPathname, LOCAL_APP_VITE_PREFIXES) ||
    isRemoteSurfaceRootAssetPath(normalizedPathname)
  ) {
    return remoteSurfaceReferrer ? desktopViteTarget() : appViteTarget();
  }

  if (
    normalizedPathname === '/' ||
    normalizedPathname === '/favicon.ico' ||
    LOCAL_APP_VITE_PREFIXES.some(
      prefix => normalizedPathname === prefix || normalizedPathname.startsWith(`${prefix}/`)
    )
  ) {
    return appViteTarget();
  }

  return isDocumentNavigation
    ? { host: '127.0.0.1', port: LOCAL_PUBLIC_API_PORT }
    : appViteTarget();
}

function resolveLocalProxyRequestPath(rawUrl) {
  const normalizedUrl = typeof rawUrl === 'string' && rawUrl.length > 0 ? rawUrl : '/';
  try {
    const parsed = new URL(normalizedUrl, 'http://localhost');
    const remotePrefixedViteAssetPath = getRemotePrefixedViteAssetPath(parsed.pathname);
    if (!remotePrefixedViteAssetPath) {
      return normalizedUrl;
    }
    const rewrittenPath = `${remotePrefixedViteAssetPath}${parsed.search}${parsed.hash}`;
    return rewrittenPath || '/';
  } catch {
    return normalizedUrl;
  }
}

function isExplicitRemoteViteRequest(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) {
    return false;
  }
  return (
    rawUrl.startsWith('/remote-access/src/') ||
    rawUrl.startsWith('/remote-access/@vite') ||
    rawUrl.startsWith('/remote-access/@react-refresh') ||
    rawUrl.startsWith('/remote-access/@fs/') ||
    rawUrl.startsWith('/remote-access/node_modules/') ||
    rawUrl.startsWith('/remote-access/models/')
  );
}

function isExplicitDesktopViteRawRequest(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) {
    return false;
  }
  return (
    rawUrl.startsWith('/@vite-plugin-checker-runtime') ||
    rawUrl.startsWith('/@react-refresh') ||
    rawUrl.startsWith('/@vite/client') ||
    rawUrl.startsWith('/@vite/') ||
    rawUrl.startsWith('/src/') ||
    rawUrl.startsWith('/shared/') ||
    rawUrl.startsWith('/@fs/') ||
    rawUrl.startsWith('/node_modules/') ||
    rawUrl.startsWith('/assets/')
  );
}

function isExplicitDesktopViteRequest(pathname) {
  const normalizedPathname = normalizeProxyPathname(pathname);
  if (
    normalizedPathname === '/@vite-plugin-checker-runtime' ||
    normalizedPathname === '/@react-refresh' ||
    normalizedPathname === '/@vite/client' ||
    normalizedPathname.startsWith('/@vite/')
  ) {
    return true;
  }
  return (
    pathMatchesPrefix(normalizedPathname, LOCAL_APP_VITE_PREFIXES) ||
    isRemoteSurfaceRootAssetPath(normalizedPathname)
  );
}

function getLatestMtimeMs(entryPath) {
  if (!fs.existsSync(entryPath)) {
    return 0;
  }
  const stat = fs.statSync(entryPath);
  if (!stat.isDirectory()) {
    return stat.mtimeMs;
  }
  let latest = stat.mtimeMs;
  for (const child of fs.readdirSync(entryPath)) {
    latest = Math.max(latest, getLatestMtimeMs(path.join(entryPath, child)));
  }
  return latest;
}

function shouldRebuildOpenApiGeneratedTypes() {
  const strictTypesBuild = String(process.env.AGLIT_DEV_STRICT_TYPES_BUILD || '0') === '1';
  if (!strictTypesBuild) {
    return false;
  }
  if (String(process.env.AGLIT_DEV_SKIP_TYPES_BUILD || '0') === '1') {
    return false;
  }
  if (String(process.env.AGLIT_DEV_FORCE_TYPES_BUILD || '0') === '1') {
    return true;
  }

  const outputPaths = [
    path.join(REPO_ROOT, 'packages', 'types', 'dist', 'index.js'),
    path.join(REPO_ROOT, 'packages', 'types', 'dist', 'generated', 'runtime-api-types.js'),
    path.join(REPO_ROOT, 'packages', 'types', 'dist', 'generated', 'public-api-types.js'),
  ];

  if (outputPaths.some(outputPath => !fs.existsSync(outputPath))) {
    return true;
  }

  const sourcePaths = [
    path.join(REPO_ROOT, 'packages', 'types', 'src'),
    path.join(REPO_ROOT, 'packages', 'types', 'schema'),
    path.join(REPO_ROOT, 'scripts', 'sync'),
    path.join(REPO_ROOT, 'packages', 'public-api', 'public-api.openapi.yaml'),
    path.join(REPO_ROOT, 'packages', 'desktop-app', 'runtime-api.openapi.yaml'),
    path.join(REPO_ROOT, 'packages', 'desktop-app', 'remote-api.openapi.yaml'),
  ];

  const latestSourceMtime = sourcePaths.reduce(
    (latest, sourcePath) => Math.max(latest, getLatestMtimeMs(sourcePath)),
    0
  );
  const earliestOutputMtime = outputPaths.reduce(
    (earliest, outputPath) => Math.min(earliest, getLatestMtimeMs(outputPath)),
    Number.POSITIVE_INFINITY
  );

  return latestSourceMtime > earliestOutputMtime;
}

function ensureOpenApiGeneratedTypesAreCurrent() {
  if (!shouldRebuildOpenApiGeneratedTypes()) {
    console.log(
      `${CYAN}[public-api] Fast dev mode: reusing current OpenAPI-generated types (set AGLIT_DEV_STRICT_TYPES_BUILD=1 to rebuild on startup).${RESET}`
    );
    return;
  }
  console.log(
    `${CYAN}[public-api] Syncing OpenAPI-generated types before worker dev startup...${RESET}`
  );
  execSync('pnpm --filter @aglit-ai/types run build', {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  });
}

function isPidAlive(pid) {
  const numericPid = Number.parseInt(String(pid), 10);
  if (!Number.isFinite(numericPid) || numericPid <= 0) {
    return false;
  }
  try {
    process.kill(numericPid, 0);
    return true;
  } catch (error) {
    // Permission failures do not establish that another owner's process exited.
    return error?.code !== 'ESRCH';
  }
}

function isPublicApiDevProcess(commandLine, executable) {
  const executableName = path.posix.basename(String(executable || '').replace(/\\/g, '/'));
  if (!/^(?:node|nodejs)(?:\.exe)?$/i.test(executableName)) {
    return false;
  }
  const argumentsList = String(commandLine || '').match(/"(?:\\.|[^"\\])*"|'[^']*'|\S+/g) || [];
  // Diagnostic Node/Python/shell payloads can mention this filename without
  // executing the launcher. Match a real Node script argument, never eval text.
  if (argumentsList.some(argument => /^(?:-e|-p|--eval|--print)(?:=|$)/.test(argument))) {
    return false;
  }
  return argumentsList.slice(1).some(argument =>
    /(?:^|\/)infra\/scripts\/dev-local\.js$/.test(
      argument.replace(/^(["'])([\s\S]*)\1$/, '$2').replace(/\\/g, '/')
    )
  );
}

function listRunningPublicApiDevPids() {
  if (process.platform === 'win32') {
    try {
      const psScript = [
        '$rows = Get-CimInstance Win32_Process | Select-Object ProcessId,Name,CommandLine;',
        '$rows | ConvertTo-Json -Compress',
      ].join(' ');
      const escaped = psScript.replace(/"/g, '\\"');
      const payload = execSync(`powershell -NoProfile -Command "${escaped}"`, {
        stdio: ['ignore', 'pipe', 'ignore'],
        encoding: 'utf-8',
      }).trim();
      if (!payload) {
        return [];
      }
      const parsed = JSON.parse(payload);
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      return rows
        .map(row => ({
          pid: Number.parseInt(row.ProcessId, 10),
          executable: row.Name || '',
          commandLine: (row.CommandLine || '').replace(/\\/g, '/'),
        }))
        .filter(
          row =>
            Number.isFinite(row.pid) &&
            row.pid > 0 &&
            isPublicApiDevProcess(row.commandLine, row.executable)
        )
        .map(row => row.pid);
    } catch {
      throw new Error('Unable to inspect existing Public API dev owners; leaving them running.');
    }
  }

  try {
    const executables = new Map(
      execSync('ps -axo pid=,comm=', {
        stdio: ['ignore', 'pipe', 'ignore'],
        encoding: 'utf-8',
      })
        .trim()
        .split('\n')
        .map(row => row.trim().match(/^(\d+)\s+(.*)$/))
        .filter(Boolean)
        .map(match => [Number.parseInt(match[1], 10), match[2]])
    );
    const rows = execSync('ps -axo pid=,command=', {
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf-8',
    })
      .trim()
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean);
    const pids = [];
    for (const row of rows) {
      const match = row.match(/^(\d+)\s+(.*)$/);
      if (!match) {
        continue;
      }
      const pid = Number.parseInt(match[1], 10);
      const commandLine = (match[2] || '').replace(/\\/g, '/');
      if (
        Number.isFinite(pid) &&
        pid > 0 &&
        isPublicApiDevProcess(commandLine, executables.get(pid))
      ) {
        pids.push(pid);
      }
    }
    return pids;
  } catch {
    throw new Error('Unable to inspect existing Public API dev owners; leaving them running.');
  }
}

function listChildPidsUnix(pid) {
  try {
    return execSync(`pgrep -P ${pid}`, {
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf-8',
    })
      .trim()
      .split(/\s+/)
      .map(value => Number.parseInt(value, 10))
      .filter(value => Number.isFinite(value) && value > 0);
  } catch {
    return [];
  }
}

function killProcessTree(pid, signal = 'SIGTERM') {
  const numericPid = Number.parseInt(String(pid), 10);
  if (!Number.isFinite(numericPid) || numericPid <= 0 || numericPid === process.pid) {
    return;
  }
  if (process.platform === 'win32') {
    try {
      execSync(`taskkill /PID ${numericPid} /T /F`, { stdio: 'ignore' });
    } catch {
      // Ignore if process already exited.
    }
    return;
  }
  for (const childPid of listChildPidsUnix(numericPid)) {
    killProcessTree(childPid, signal);
  }
  try {
    process.kill(numericPid, signal);
  } catch {
    // Ignore if process already exited.
  }
}

function readJsonFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) {
      return null;
    }
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

function writePublicApiDevLock() {
  fs.mkdirSync(DEV_LOCK_DIR, { recursive: true });
  fs.writeFileSync(
    PUBLIC_API_DEV_LOCK_PATH,
    JSON.stringify(
      {
        pid: process.pid,
        priority: Number(process.env.AGLIT_PUBLIC_API_DEV_PRIORITY) || 0,
        mode: useRemoteKv ? 'remote-kv' : 'local',
        startedAt: new Date().toISOString(),
        cwd: process.cwd(),
      },
      null,
      2
    ) + '\n',
    'utf-8'
  );
}

function ensureWorkspacePackageLink(packageName, packageDir) {
  const packageScopeDir = path.join(REPO_ROOT, 'node_modules', '@aglit-ai');
  const linkPath = path.join(packageScopeDir, packageName);
  const expectedTarget = path.relative(packageScopeDir, packageDir);

  try {
    fs.mkdirSync(packageScopeDir, { recursive: true });
    const existing = fs.lstatSync(linkPath, { throwIfNoEntry: false });
    if (existing) {
      if (!existing.isSymbolicLink()) {
        return;
      }
      const currentTarget = fs.readlinkSync(linkPath);
      const currentResolved = path.resolve(packageScopeDir, currentTarget);
      const expectedResolved = path.resolve(packageDir);
      if (currentResolved === expectedResolved) {
        return;
      }
      fs.unlinkSync(linkPath);
    }
    fs.symlinkSync(expectedTarget, linkPath, 'dir');
    console.log(
      `${CYAN}[public-api] Linked @aglit-ai/${packageName} to workspace package.${RESET}`
    );
  } catch (error) {
    console.warn(
      `${YELLOW}[public-api] Failed to verify @aglit-ai/${packageName} workspace link: ${error.message}${RESET}`
    );
  }
}

function ensureWorkspacePackageLinks() {
  ensureWorkspacePackageLink('types', path.join(REPO_ROOT, 'packages', 'types'));
  for (const name of ['shared-ui', 'pipeline-app', 'team-app']) {
    ensureWorkspacePackageLink(name, path.join(REPO_ROOT, 'packages', name));
  }
  ensureWorkspacePackageLink(
    'public-api-client',
    path.join(REPO_ROOT, 'packages', 'public-api-client')
  );
}

ensureWorkspacePackageLinks();
ensureOpenApiGeneratedTypesAreCurrent();

// Wrangler consumes compiled package entries. Rebuild this small dependency chain
// in order on direct API startup; the workspace supervisor owns continuous watches.
for (const [name, script, output] of [
  ['shared-ui', 'build:management', 'dist/management/index.js'],
  ['pipeline-app', 'build:ui', 'dist/index.js'],
  ['team-app', 'build:module', 'dist/index.js'],
]) {
  const packageRoot = path.join(REPO_ROOT, 'packages', name);
  if (getLatestMtimeMs(path.join(packageRoot, 'src')) > getLatestMtimeMs(path.join(packageRoot, output))) {
    execSync('pnpm --filter @aglit-ai/' + name + ' run ' + script, { cwd: REPO_ROOT, stdio: 'inherit' });
  }
}


function clearPublicApiDevLock() {
  const current = readJsonFile(PUBLIC_API_DEV_LOCK_PATH);
  if (!current || Number(current.pid) !== process.pid) {
    return;
  }
  try {
    fs.rmSync(PUBLIC_API_DEV_LOCK_PATH, { force: true });
  } catch {
    // Ignore lock cleanup failures.
  }
}

function ensureSinglePublicApiDevInstance() {
  const current = readJsonFile(PUBLIC_API_DEV_LOCK_PATH);
  const existingPid = Number(current?.pid);
  if (
    Number.isFinite(existingPid) &&
    existingPid > 0 &&
    existingPid !== process.pid &&
    isPidAlive(existingPid)
  ) {
    console.log(
      `${YELLOW}Public API dev startup is already owned by a ${current?.mode || 'local'} stack (pid=${existingPid}); leaving it running.${RESET}`
    );
    return false;
  }

  for (const pid of listRunningPublicApiDevPids()) {
    if (pid !== process.pid && isPidAlive(pid)) {
      console.log(
        `${YELLOW}Public API dev startup is already owned by another launcher (pid=${pid}); leaving it running.${RESET}`
      );
      return false;
    }
  }
  writePublicApiDevLock();
  return true;
}

function resolveWranglerCommand() {
  const binName = process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler';
  const localCandidates = [
    path.resolve(__dirname, '..', '..', 'node_modules', '.bin', binName),
    path.resolve(__dirname, '..', '..', '..', 'node_modules', '.bin', binName),
    path.resolve(__dirname, '..', '..', '..', '..', 'node_modules', '.bin', binName),
  ];

  for (const candidate of localCandidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  // A partially relinked hoisted pnpm install can retain the package while losing `.bin`.
  // On POSIX the package entry is executable and keeps local dev restartable without a global CLI.
  if (process.platform !== 'win32') {
    try {
      const packagePath = require.resolve('wrangler/package.json', { paths: [REPO_ROOT] });
      const packageBin = path.join(path.dirname(packagePath), 'bin', 'wrangler.js');
      if (fs.existsSync(packageBin)) {
        return packageBin;
      }
    } catch {
      // Fall through to PATH lookup for standard/global installations.
    }
  }

  return 'wrangler';
}

function ensureRemoteAccessDist(dirName) {
  const distDir = path.resolve(__dirname, '..', '..', dirName);
  if (fs.existsSync(distDir)) {
    return;
  }

  fs.mkdirSync(distDir, { recursive: true });
  const placeholder =
    '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>';
  fs.writeFileSync(path.join(distDir, 'index.html'), placeholder, 'utf8');
  console.log(`${CYAN}Created placeholder remote access dist at ${distDir}${RESET}`);
}

function resolveRemoteAccessAssetsDir() {
  return isProdMode ? STABLE_REMOTE_ACCESS_DIST_DIR : DEV_REMOTE_ACCESS_DIST_DIR;
}

function ensureRemoteAccessDists() {
  ensureRemoteAccessDist(STABLE_REMOTE_ACCESS_DIST_DIR);
  ensureRemoteAccessDist(resolveRemoteAccessAssetsDir());
}

function enableRemoteKvBindings(tomlSource) {
  const remoteKvBindings = new Set(['USER_SESSIONS', 'USER_REGISTRY', 'EMAIL_TO_USER_ID']);
  const parts = tomlSource.split(/(?=\[\[kv_namespaces\]\])/);
  return parts
    .map(part => {
      if (!part.startsWith('[[kv_namespaces]]')) {
        return part;
      }
      const nextSection = part.search(/\n\[\[/);
      const block = nextSection === -1 ? part : part.slice(0, nextSection);
      const after = nextSection === -1 ? '' : part.slice(nextSection);
      const binding = block.match(/binding\s*=\s*"([^"]+)"/)?.[1];
      if (/^\s*remote\s*=/m.test(block) || !binding || !remoteKvBindings.has(binding)) {
        return part;
      }
      return `${block.replace(/(\nid\s*=\s*"[^"]+")/, '$1\nremote = true')}${after}`;
    })
    .join('');
}

function resolveWorkerConfigPath(worker) {
  const cwd = path.resolve(__dirname, '..', '..');
  const configPath = path.join(cwd, worker.config);
  let source = fs.readFileSync(configPath, 'utf8');
  let changed = false;

  const localSource = prepareLocalWorkerConfig(source, isolateLocalKv, DEFAULT_LOCAL_APP_HOST);
  if (localSource !== source) {
    source = localSource;
    changed = true;
  }

  if (!isProdMode && worker.name === 'public-api') {
    const assetsDir = resolveRemoteAccessAssetsDir();
    const rewritten = source.replace(
      /directory\s*=\s*"\.\/(?:chat-dist|remote-access-dist|remote-access-dev-dist)"/,
      `directory = "./${assetsDir}"`
    );
    if (rewritten !== source) {
      source = rewritten;
      changed = true;
    }
  }

  if (useRemoteKv) {
    const withRemoteKv = enableRemoteKvBindings(source);
    if (withRemoteKv !== source) {
      source = withRemoteKv;
      changed = true;
    }
  }

  if (!changed) {
    return configPath;
  }

  const generatedConfigPath = path.join(
    cwd,
    worker.name === 'public-api'
      ? 'wrangler.public-api.dev.toml'
      : `wrangler.${worker.name}.dev.toml`
  );
  fs.writeFileSync(generatedConfigPath, source, 'utf8');
  return generatedConfigPath;
}

function loadEnvFile(envFileName) {
  if (!loadEnvFile.loadedEnvKeys) {
    loadEnvFile.loadedEnvKeys = new Set();
  }
  const loadedEnvKeys = loadEnvFile.loadedEnvKeys;
  // Prefer repo-root env files so we don't accidentally run with stale duplicated
  // env files under packages/public-api. (There is no HMR for wrangler vars/secrets,
  // so loading the right file at process start matters.)
  const packageRoot = path.resolve(__dirname, '..', '..');
  const repoRoot = path.resolve(__dirname, '..', '..', '..', '..');

  const candidates = [
    // Canonical env files at repo root (preferred)
    path.resolve(repoRoot, envFileName),
    // Legacy package-local env files (fallback)
    path.resolve(packageRoot, envFileName),
  ];

  const existingCandidates = candidates.filter(p => fs.existsSync(p));
  if (existingCandidates.length === 0) {
    return false;
  }

  const keysLoadedFromThisEnvFile = new Set();
  for (const envPath of existingCandidates) {
    const contents = fs.readFileSync(envPath, 'utf8');
    contents.split(/\r?\n/).forEach(line => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) {
        return;
      }
      const equalsIndex = trimmed.indexOf('=');
      if (equalsIndex === -1) {
        return;
      }
      const key = trimmed.slice(0, equalsIndex).trim();
      if (!key || keysLoadedFromThisEnvFile.has(key)) {
        return;
      }
      const rawValue = trimmed.slice(equalsIndex + 1).trim();
      const unquoted = rawValue.replace(/^['"]|['"]$/g, '');
      if (process.env[key] === undefined || loadedEnvKeys.has(key)) {
        process.env[key] = unquoted;
        loadedEnvKeys.add(key);
        keysLoadedFromThisEnvFile.add(key);
      }
    });
  }
  return true;
}

function loadEnvironment() {
  const envFiles = isProdMode
    ? [
        '.env.shared',
        `.env.production.${PLATFORM_SUFFIX}`,
        '.env.production',
        `.env.${PLATFORM_SUFFIX}`,
        '.env',
        '.env.local',
      ]
    : [
        '.env.shared',
        `.env.development.${PLATFORM_SUFFIX}`,
        '.env.development',
        `.env.${PLATFORM_SUFFIX}`,
        '.env',
        '.env.local',
      ];
  const loadedFiles = [];
  for (const envFile of envFiles) {
    if (loadEnvFile(envFile)) {
      loadedFiles.push(envFile);
    }
  }
  if (isProdMode) {
    const hasProductionEnv = loadedFiles.some(file => file.startsWith('.env.production'));
    if (!hasProductionEnv && loadedFiles.length === 0) {
      console.log(`${YELLOW}Warning: No .env.production found${RESET}`);
      return;
    }
  } else if (loadedFiles.length === 0) {
    console.log(`${YELLOW}Warning: No .env.development found${RESET}`);
    return;
  }

  if (loadedFiles.length > 0) {
    const joined = loadedFiles.join(', ');
    console.log(`${GREEN}Loaded environment from ${joined}${RESET}`);
  }
}

function readEnvValue(envFileName, key) {
  const packageRoot = path.resolve(__dirname, '..', '..');
  const repoRoot = path.resolve(__dirname, '..', '..', '..', '..');
  const candidates = [path.resolve(repoRoot, envFileName), path.resolve(packageRoot, envFileName)];

  for (const envPath of candidates) {
    if (!fs.existsSync(envPath)) {
      continue;
    }
    const contents = fs.readFileSync(envPath, 'utf8');
    for (const line of contents.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) {
        continue;
      }
      const equalsIndex = trimmed.indexOf('=');
      if (equalsIndex === -1) {
        continue;
      }
      const currentKey = trimmed.slice(0, equalsIndex).trim();
      if (currentKey !== key) {
        continue;
      }
      const rawValue = trimmed.slice(equalsIndex + 1).trim();
      return rawValue.replace(/^['"]|['"]$/g, '');
    }
  }

  return null;
}

function normalizeLocalStripeConfig() {
  if (isProdMode || process.env.AGLIT_STRIPE_FORCE_TEST_IN_DEV === '1') {
    return;
  }

  const stripeSecret = (process.env.STRIPE_SECRET_KEY || '').trim();
  const hasPriceIds =
    !!process.env.STRIPE_PRO_PRICE_ID ||
    !!process.env.STRIPE_BUSINESS_PRICE_ID ||
    !!process.env.STRIPE_ENTERPRISE_PRICE_ID;

  if (!stripeSecret.startsWith('sk_test_') || !hasPriceIds) {
    return;
  }

  const liveSecret = readEnvValue('.env.production', 'STRIPE_SECRET_KEY');
  const liveWebhook = readEnvValue('.env.production', 'STRIPE_WEBHOOK_SECRET');

  if (!liveSecret || !liveSecret.startsWith('sk_live_') || !liveWebhook) {
    console.log(
      `${YELLOW}Warning: Local dev has a test Stripe key but live price IDs and no usable production Stripe fallback was found.${RESET}`
    );
    return;
  }

  process.env.STRIPE_SECRET_KEY = liveSecret;
  process.env.STRIPE_WEBHOOK_SECRET = liveWebhook;
  console.log(
    `${YELLOW}Using production Stripe credentials for local public-api dev because shared price IDs are live-only.${RESET}`
  );
}

ensureRemoteAccessDists();

function prefixOutput(prefix, color, stream) {
  let buffer = '';
  stream.on('data', data => {
    buffer += data.toString();
    const lines = buffer.split('\n');
    buffer = lines.pop(); // Keep incomplete line in buffer
    lines.forEach(line => {
      if (line.trim()) {
        console.log(`${color}[${prefix}]${RESET} ${line}`);
      }
    });
  });
}

function loadAPNsKey() {
  // Load APNs key from secrets folder
  const keyId = process.env.APNS_KEY_ID;
  if (!keyId) {
    return null;
  }
  const keyPath = path.resolve(__dirname, '..', '..', 'secrets', `AuthKey_${keyId}.p8`);
  if (!fs.existsSync(keyPath)) {
    console.log(`${YELLOW}Warning: APNs key not found at ${keyPath}${RESET}`);
    return null;
  }
  return fs.readFileSync(keyPath, 'utf8');
}

function loadAppleSignInKey() {
  // Load Apple Sign In private key from secrets folder
  const keyId = process.env.APPLE_KEY_ID;
  if (!keyId) {
    return null;
  }
  // Try multiple naming conventions for the Apple Sign In key
  const possiblePaths = [
    path.resolve(__dirname, '..', '..', 'secrets', `AuthKey_${keyId}.p8`),
    path.resolve(__dirname, '..', '..', 'secrets', `AppleSignIn_${keyId}.p8`),
    path.resolve(__dirname, '..', '..', 'secrets', `SignInWithApple_${keyId}.p8`),
  ];

  for (const keyPath of possiblePaths) {
    if (fs.existsSync(keyPath)) {
      console.log(`${GREEN}✓ Loaded Apple Sign In key from ${path.basename(keyPath)}${RESET}`);
      return fs.readFileSync(keyPath, 'utf8');
    }
  }

  console.log(`${YELLOW}Warning: Apple Sign In key not found. Expected one of:${RESET}`);
  possiblePaths.forEach(p => console.log(`  - ${path.basename(p)}`));
  console.log(`${YELLOW}Place the .p8 key file in packages/public-api/secrets/${RESET}`);
  return null;
}

async function assertDevPortsAvailable() {
  const ports = new Set([
    ...WORKERS.flatMap(worker => [worker.port, worker.inspectorPort]),
    LOCAL_SUBDOMAIN_PROXY_PORT,
  ]);
  for (const port of ports) {
    await new Promise((resolve, reject) => {
      const probe = net.createServer();
      probe.once('error', error =>
        reject(
          new Error(
            `Local development port ${port} is unavailable (${error.code}); stop or reuse its owning dev service. No process was terminated by port.`
          )
        )
      );
      probe.listen(port, LOCAL_DEV_BIND_HOST, () => probe.close(resolve));
    });
  }
}

function startWorker(worker) {
  const cwd = path.resolve(__dirname, '..', '..');
  const wranglerCmd = resolveWranglerCommand();
  const workerConfigPath = resolveWorkerConfigPath(worker);
  const listenIp = LOCAL_DEV_BIND_HOST;

  console.log(`${worker.color}[${worker.name}]${RESET} Starting on port ${worker.port}...`);

  const wranglerArgs = [
    'dev',
    '--log-level',
    process.env.AGLIT_DEV_VERBOSE_LOGS === '1' ? 'log' : 'warn',
    '--config',
    workerConfigPath,
    '--port',
    String(worker.port),
    '--inspector-port',
    String(worker.inspectorPort),
    '--ip',
    listenIp,
  ];

  if (isolateLocalKv) {
    wranglerArgs.push('--local');
    wranglerArgs.push('--persist-to', '.wrangler/state/dev');
  }

  // Default local-dev executes the worker locally with its own persisted KV.
  // Do not pass Wrangler `--remote`: that runs the worker on Cloudflare's edge,
  // where localhost device proxying returns Cloudflare 1003 and freezes bootstrap.
  for (const [key, value] of Object.entries(LOCAL_OVERRIDES)) {
    wranglerArgs.push('--var', `${key}:${value}`);
  }

  // Load APNs key from secrets folder
  const apnsKey = loadAPNsKey();
  if (apnsKey) {
    process.env.APNS_KEY = apnsKey;
  }

  // Load Apple Sign In key from secrets folder
  const appleSignInKey = loadAppleSignInKey();
  if (appleSignInKey) {
    process.env.APPLE_PRIVATE_KEY = appleSignInKey;
  }

  const secretEnv = [];
  for (const secretName of SECRET_VARS) {
    const value = process.env[secretName];
    if (value) {
      secretEnv.push(`${secretName}=${JSON.stringify(value)}`);
    }
  }
  let secretEnvPath = null;
  if (secretEnv.length > 0) {
    const secretEnvDir = path.join(cwd, '.wrangler', 'state', 'dev');
    fs.mkdirSync(secretEnvDir, { recursive: true });
    secretEnvPath = path.join(secretEnvDir, `.dev.vars.${worker.name}.${process.pid}`);
    fs.writeFileSync(secretEnvPath, `${secretEnv.join('\n')}\n`, { mode: 0o600 });
    wranglerArgs.push('--env-file', secretEnvPath);
  }

  // Pass env overrides from .env.development (override wrangler.toml values)
  for (const varName of ENV_OVERRIDES) {
    const value = process.env[varName];
    if (value) {
      wranglerArgs.push('--var', `${varName}:${value}`);
    }
  }

  const child =
    process.platform === 'win32'
      ? spawn('cmd.exe', ['/c', wranglerCmd, ...wranglerArgs], {
          cwd,
          env: process.env,
        })
      : spawn(wranglerCmd, wranglerArgs, {
          cwd,
          env: process.env,
        });

  prefixOutput(worker.name, worker.color, child.stdout);
  prefixOutput(worker.name, worker.color, child.stderr);

  child.on('error', err => {
    console.error(`${worker.color}[${worker.name}]${RESET} Error: ${err.message}`);
  });

  child.on('close', code => {
    if (secretEnvPath) {
      try {
        fs.unlinkSync(secretEnvPath);
      } catch {}
    }
    console.log(`${worker.color}[${worker.name}]${RESET} Exited with code ${code}`);
  });

  return child;
}

function verifyRemoteWranglerAuthentication() {
  if (!useRemoteKv) {
    return;
  }
  const cwd = path.resolve(__dirname, '..', '..');
  const wranglerCmd = resolveWranglerCommand();
  const result = spawnSync(wranglerCmd, ['whoami'], {
    cwd,
    env: process.env,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  if (result.status === 0) {
    return;
  }
  const detail = String(result.stderr || result.stdout || '').trim();
  throw new Error(
    [
      'Cloudflare authentication is unavailable for production-backed local development.',
      'Run `pnpm --filter @aglit-ai/public-api exec wrangler login`, then retry `pnpm run dev`.',
      'Isolated in-memory KV is `pnpm --filter @aglit-ai/public-api run dev:local`.',
      'The existing local worker was left running so web and mobile development do not go offline.',
      detail,
    ]
      .filter(Boolean)
      .join('\n')
  );
}

function applyLocalProxyForwardedProto(headers) {
  const nextHeaders = Object.fromEntries(
    Object.entries(headers).filter(([name]) => !name.startsWith(':'))
  );
  nextHeaders['x-forwarded-proto'] = LOCAL_APP_PUBLIC_PROTOCOL;
  nextHeaders['x-forwarded-ssl'] = LOCAL_APP_PUBLIC_PROTOCOL === 'https' ? 'on' : 'off';
  nextHeaders['x-aglit-local-dev-surface'] = '1';
  return nextHeaders;
}

function sanitizeLocalProxyResponseHeaders(headers) {
  const nextHeaders = { ...headers };
  for (const name of [
    'connection',
    'keep-alive',
    'proxy-connection',
    'transfer-encoding',
    'upgrade',
  ]) {
    delete nextHeaders[name];
    delete nextHeaders[
      name.replace(/(^|-)([a-z])/g, (_match, prefix, letter) => `${prefix}${letter.toUpperCase()}`)
    ];
  }
  return nextHeaders;
}

function startLocalSubdomainHostProxy() {
  const tlsCerts = LOCAL_APP_PUBLIC_PROTOCOL === 'https' ? assertLocalDevTlsCerts() : null;
  const requestListener = (req, res) => {
    const originalHost =
      req.headers.host ||
      req.headers[':authority'] ||
      `${DEFAULT_LOCAL_APP_HOST}:${LOCAL_SUBDOMAIN_PROXY_PORT}`;
    const originalHostname = originalHost.replace(/:\d+$/, '').trim().toLowerCase();
    const canonicalAppOrigin = `${LOCAL_APP_PUBLIC_PROTOCOL}://${DEFAULT_LOCAL_APP_HOST}`;
    if (
      originalHostname === '127.0.0.1' ||
      originalHostname === 'localhost' ||
      originalHostname === 'aglit.app' ||
      originalHostname === 'www.aglit.app' ||
      originalHostname === 'aglit.test' ||
      originalHostname === 'www.aglit.test' ||
      originalHostname === 'console.aglit.test'
    ) {
      const redirectLocation = `${canonicalAppOrigin}${req.url || '/'}`;
      res.writeHead(307, {
        Location: redirectLocation,
        'Cache-Control': 'no-store',
      });
      res.end();
      return;
    }
    const forwardedHost = resolveLocalProxyForwardedHost(originalHost);
    const forwardedHostname = forwardedHost.replace(/:\d+$/, '').trim().toLowerCase();
    const isLocalAppProxyHost = isLocalAppProxyHostname(forwardedHostname);
    const requestPathname = req.url ? new URL(req.url, 'http://localhost').pathname : '/';
    // Squad device aliases must use their registered transport, not this host's runtime.
    if (isLocalDeviceApiHostname(forwardedHostname) && !developmentSquad) {
      const proxyStartedAt = Date.now();
      const upstreamPath = resolveLocalProxyRequestPath(req.url);
      const corsHeaders = buildLocalDeviceApiCorsHeaders(req.headers.origin);
      if (req.method === 'OPTIONS' && Object.keys(corsHeaders).length > 0) {
        res.writeHead(204, corsHeaders);
        res.end();
        return;
      }
      const upstreamHeaders = applyLocalProxyForwardedProto(req.headers);
      upstreamHeaders.host = `127.0.0.1:${LOCAL_REMOTE_ACCESS_PORT}`;
      upstreamHeaders['x-forwarded-host'] = forwardedHost;
      upstreamHeaders['x-original-host'] = originalHost;
      upstreamHeaders['x-aglit-proxy-target-host'] = forwardedHost;
      logLocalSubdomainProxy(
        `[subdomain-host-proxy] device-api ${forwardedHost}${req.url || '/'} -> http://127.0.0.1:${LOCAL_REMOTE_ACCESS_PORT}${upstreamPath}`
      );
      req.on('aborted', () => {
        console.warn(
          `[subdomain-host-proxy] device-api client aborted ${req.method} ${upstreamPath} after ${Date.now() - proxyStartedAt}ms`
        );
      });
      res.on('finish', () => {
        logLocalSubdomainProxy(
          `[subdomain-host-proxy] device-api complete ${req.method} ${upstreamPath} status=${res.statusCode} totalMs=${Date.now() - proxyStartedAt}`
        );
      });
      const upstreamRequest = http.request(
        {
          host: '127.0.0.1',
          port: LOCAL_REMOTE_ACCESS_PORT,
          method: req.method,
          path: upstreamPath,
          headers: upstreamHeaders,
        },
        upstreamResponse => {
          if (res.destroyed) {
            upstreamResponse.destroy();
            return;
          }
          logLocalSubdomainProxy(
            `[subdomain-host-proxy] device-api upstream response ${req.method} ${upstreamPath} status=${upstreamResponse.statusCode || 0} firstByteMs=${Date.now() - proxyStartedAt}`
          );
          res.writeHead(upstreamResponse.statusCode || 502, {
            ...sanitizeLocalProxyResponseHeaders(upstreamResponse.headers),
            ...corsHeaders,
          });
          upstreamResponse.pipe(res);
        }
      );
      upstreamRequest.on('finish', () => {
        logLocalSubdomainProxy(
          `[subdomain-host-proxy] device-api upstream request body sent ${req.method} ${upstreamPath} bodySentMs=${Date.now() - proxyStartedAt}`
        );
      });
      upstreamRequest.on('error', error => {
        if (res.destroyed) return;
        if (res.headersSent) {
          res.destroy(error);
          return;
        }
        console.warn(
          `[subdomain-host-proxy] device-api upstream error ${req.method} ${upstreamPath} after ${Date.now() - proxyStartedAt}ms: ${error.message}`
        );
        res.writeHead(502, { 'content-type': 'application/json', ...corsHeaders });
        res.end(
          JSON.stringify({
            error: 'Local device API upstream failed',
            message: error.message,
          })
        );
      });
      bindHttpProxyLifecycle(req, res, upstreamRequest);
      req.pipe(upstreamRequest);
      return;
    }
    if (!isLocalAppProxyHost && tryServeLocalRemoteAccessStaticAsset(req, res, requestPathname)) {
      logLocalSubdomainProxy(
        `[subdomain-host-proxy] served local remote asset ${requestPathname} from ${resolveRemoteAccessAssetsDir()}`
      );
      return;
    }
    const localClientHint = getLocalClientHint(req.url, req.headers);
    const prefersBundledMobileShell = localClientHint === 'mobile';
    if (
      typeof requestPathname === 'string' &&
      (requestPathname === '/' ||
        requestPathname === '/remote-access' ||
        requestPathname.startsWith('/remote-access/') ||
        requestPathname === '/employees' ||
        requestPathname.startsWith('/employees/')) &&
      !requestPathname.startsWith('/remote-access/api/') &&
      !prefersBundledMobileShell
    ) {
      const shouldForceDesktopVite = requestPathname === '/' && !isLocalAppProxyHost;
      if (!shouldForceDesktopVite) {
        logLocalSubdomainProxy(
          `[subdomain-host-proxy] keeping remote surface on public-api for ${requestPathname} host=${originalHost} forwarded=${forwardedHost}`
        );
      } else {
        logLocalSubdomainProxy(
          `[subdomain-host-proxy] forcing desktop vite for ${requestPathname} host=${originalHost} forwarded=${forwardedHost}`
        );
        const upstreamPath = resolveLocalProxyRequestPath(req.url);
        const upstreamHeaders = applyLocalProxyForwardedProto(req.headers);
        upstreamHeaders.host = `127.0.0.1:${LOCAL_DESKTOP_VITE_PORT}`;
        upstreamHeaders['x-forwarded-host'] = forwardedHost;
        upstreamHeaders['x-original-host'] = originalHost;
        upstreamHeaders['x-aglit-proxy-target-host'] = forwardedHost;
        const upstreamRequest = http.request(
          {
            host: '127.0.0.1',
            port: LOCAL_DESKTOP_VITE_PORT,
            method: req.method,
            path: upstreamPath,
            headers: upstreamHeaders,
          },
          upstreamResponse => {
            if (res.destroyed) {
              upstreamResponse.destroy();
              return;
            }
            res.writeHead(
              upstreamResponse.statusCode || 502,
              sanitizeLocalProxyResponseHeaders(upstreamResponse.headers)
            );
            upstreamResponse.pipe(res);
          }
        );
        upstreamRequest.on('error', error => {
          if (res.destroyed) return;
          if (res.headersSent) {
            res.destroy(error);
            return;
          }
          res.writeHead(502, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              error: 'Local desktop Vite upstream failed',
              message: error.message,
            })
          );
        });
        bindHttpProxyLifecycle(req, res, upstreamRequest);
        req.pipe(upstreamRequest);
        return;
      }
    }
    const explicitRemoteViteRequest = isExplicitRemoteViteRequest(req.url);
    const explicitDesktopViteRequest =
      isExplicitDesktopViteRawRequest(req.url) || isExplicitDesktopViteRequest(requestPathname);
    const remotePrefixedViteAssetPath = explicitRemoteViteRequest
      ? resolveLocalProxyRequestPath(req.url)
      : getRemotePrefixedViteAssetPath(requestPathname);
    const forceDesktopRemoteSurface =
      typeof requestPathname === 'string' &&
      requestPathname === '/' &&
      !prefersBundledMobileShell &&
      !isLocalAppProxyHost;
    const upstreamTarget = prefersBundledMobileShell
      ? { host: '127.0.0.1', port: LOCAL_PUBLIC_API_PORT }
      : isDesktopViteHmrPath(requestPathname)
        ? { host: '127.0.0.1', port: LOCAL_DESKTOP_VITE_PORT }
        : isAppViteHmrPath(requestPathname)
          ? { host: '127.0.0.1', port: LOCAL_APP_VITE_PORT }
          : forceDesktopRemoteSurface && !requestPathname.startsWith('/remote-access/api/')
            ? { host: '127.0.0.1', port: LOCAL_DESKTOP_VITE_PORT }
            : isLocalAppProxyHost
              ? resolveLocalAppHostUpstream(requestPathname, req.headers, req.url, req.method)
              : explicitDesktopViteRequest || remotePrefixedViteAssetPath
                ? { host: '127.0.0.1', port: LOCAL_DESKTOP_VITE_PORT }
                : { host: '127.0.0.1', port: LOCAL_SUBDOMAIN_UPSTREAM_PORT };
    const upstreamHeaders = applyLocalProxyForwardedProto(req.headers);
    upstreamHeaders.host = `${upstreamTarget.host}:${upstreamTarget.port}`;
    upstreamHeaders['x-forwarded-host'] = forwardedHost;
    upstreamHeaders['x-original-host'] = originalHost;
    upstreamHeaders['x-aglit-proxy-target-host'] = forwardedHost;
    const isAuthenticatedChatDocumentShell =
      isLocalAppProxyHost &&
      upstreamTarget.port === LOCAL_PUBLIC_API_PORT &&
      Boolean(resolveChatDocumentShellPath(req.url, req.headers, req.method));
    const shouldNamespaceDesktopViteResponse =
      isAuthenticatedChatDocumentShell ||
      (isLocalAppProxyHost &&
        upstreamTarget.port === LOCAL_DESKTOP_VITE_PORT &&
        (Boolean(remotePrefixedViteAssetPath) ||
          requestPathname === '/remote-access' ||
          (requestPathname.startsWith('/remote-access/') &&
            !requestPathname.startsWith('/remote-access/api/')) ||
          /^\/employees\/[^/]+(?:\/|$)/.test(requestPathname)));
    if (shouldNamespaceDesktopViteResponse) {
      delete upstreamHeaders['accept-encoding'];
      delete upstreamHeaders['Accept-Encoding'];
    }
    if (typeof requestPathname === 'string' && requestPathname.startsWith('/remote-access/api/')) {
      delete upstreamHeaders['if-none-match'];
      delete upstreamHeaders['If-None-Match'];
      delete upstreamHeaders['if-modified-since'];
      delete upstreamHeaders['If-Modified-Since'];
      upstreamHeaders['cache-control'] = 'no-cache';
      upstreamHeaders['pragma'] = 'no-cache';
    }

    const upstreamPath =
      (isLocalAppProxyHost && resolveChatDocumentShellPath(req.url, req.headers, req.method)) ||
      resolveLocalProxyRequestPath(req.url);
    if (
      typeof req.url === 'string' &&
      (req.url.startsWith('/remote-access/src/') ||
        req.url.startsWith('/remote-access/@vite') ||
        req.url.startsWith('/@vite-plugin-checker-runtime') ||
        req.url.startsWith('/@react-refresh') ||
        req.url.startsWith('/@vite/') ||
        req.url.startsWith('/remote-access/node_modules') ||
        req.url.startsWith('/remote-access/@fs'))
    ) {
      logLocalSubdomainProxy(
        `${CYAN}[subdomain-host-proxy]${RESET} vite asset proxy ${req.url} -> http://${upstreamTarget.host}:${upstreamTarget.port}${upstreamPath} (desktopPort=${LOCAL_DESKTOP_VITE_PORT}, appPort=${LOCAL_APP_VITE_PORT}, requestPathname=${requestPathname}, explicitDesktop=${explicitDesktopViteRequest}, remotePrefixed=${remotePrefixedViteAssetPath})`
      );
    }

    const upstreamRequest = http.request(
      {
        host: upstreamTarget.host,
        port: upstreamTarget.port,
        method: req.method,
        path: upstreamPath,
        headers: upstreamHeaders,
      },
      upstreamResponse => {
        if (res.destroyed) {
          upstreamResponse.destroy();
          return;
        }
        const shouldLogViteAssetResponse =
          typeof req.url === 'string' &&
          (req.url.startsWith('/remote-access/src/') ||
            req.url.startsWith('/remote-access/@vite') ||
            req.url.startsWith('/@vite-plugin-checker-runtime') ||
            req.url.startsWith('/@react-refresh') ||
            req.url.startsWith('/@vite/') ||
            req.url.startsWith('/src/') ||
            req.url.startsWith('/node_modules/') ||
            req.url.startsWith('/remote-access/node_modules') ||
            req.url.startsWith('/@fs') ||
            req.url.startsWith('/remote-access/@fs'));
        const responseHeaders = sanitizeLocalProxyResponseHeaders(upstreamResponse.headers);
        if (
          isLocalAppProxyHost &&
          LOCAL_APP_PUBLIC_PROTOCOL === 'https' &&
          upstreamTarget.host === '127.0.0.1' &&
          upstreamTarget.port === LOCAL_PUBLIC_API_PORT &&
          typeof responseHeaders.location === 'string'
        ) {
          try {
            const location = new URL(responseHeaders.location);
            // Wrangler maps worker URL headers to its internal HTTP listener origin.
            // Restore only that exact transport origin; keep auth and other destinations intact.
            if (
              location.origin === `http://127.0.0.1:${LOCAL_PUBLIC_API_PORT}` &&
              !location.username &&
              !location.password
            ) {
              const publicOrigin = new URL(canonicalAppOrigin);
              location.protocol = publicOrigin.protocol;
              location.host = publicOrigin.host;
              location.port = publicOrigin.port;
              responseHeaders.location = location.href;
            }
          } catch {
            // Relative or malformed destinations retain the upstream response unchanged.
          }
        }
        if (shouldLogViteAssetResponse) {
          // Vite may expose an optimized dependency URL while it is still replacing the
          // corresponding chunk. Its normal one-year immutable header is safe when talking to
          // Vite directly because the optimizer rotates hashes, but it is unsafe through this
          // multiplexing proxy: a transient response can poison the browser's module cache and
          // leave the entire local app blank until the browser cache is manually cleared.
          responseHeaders['cache-control'] = 'no-store';
          delete responseHeaders.etag;
          delete responseHeaders['last-modified'];
        }
        if (shouldLogViteAssetResponse) {
          const contentTypeHeader =
            upstreamResponse.headers['content-type'] ||
            upstreamResponse.headers['Content-Type'] ||
            null;
          const normalizedContentType = Array.isArray(contentTypeHeader)
            ? contentTypeHeader.join(', ')
            : contentTypeHeader;
          const normalizedContentTypeValue =
            typeof normalizedContentType === 'string'
              ? normalizedContentType.toLowerCase()
              : String(normalizedContentType || '');
          const looksLikeHtml = normalizedContentTypeValue.includes('text/html');
          const color = looksLikeHtml ? YELLOW : CYAN;
          logLocalSubdomainProxy(
            `${color}[subdomain-host-proxy]${RESET} vite asset response ${req.url} <- http://${upstreamTarget.host}:${upstreamTarget.port}${upstreamPath} status=${upstreamResponse.statusCode || 0} content-type=${normalizedContentType || 'unknown'}`
          );
        }
        const chatShellIsHtml = String(upstreamResponse.headers['content-type'] || '')
          .toLowerCase().includes('text/html');
        if (!shouldNamespaceDesktopViteResponse || req.method === 'HEAD' ||
          (isAuthenticatedChatDocumentShell && !chatShellIsHtml)) {
          res.writeHead(upstreamResponse.statusCode || 502, responseHeaders);
          upstreamResponse.pipe(res);
          return;
        }

        const chunks = [];
        upstreamResponse.on('data', chunk => chunks.push(Buffer.from(chunk)));
        upstreamResponse.on('end', () => {
          const originalBody = Buffer.concat(chunks).toString('utf8');
          const body = Buffer.from(namespaceDesktopViteResponse(originalBody));
          responseHeaders['content-length'] = String(body.length);
          delete responseHeaders.etag;
          delete responseHeaders['last-modified'];
          responseHeaders['cache-control'] = 'no-store';
          res.writeHead(upstreamResponse.statusCode || 502, responseHeaders);
          res.end(body);
        });
      }
    );

    upstreamRequest.on('error', error => {
      if (res.destroyed) return;
      if (res.headersSent) {
        res.destroy(error);
        return;
      }
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          error: 'Local subdomain proxy upstream failed',
          message: error.message,
          debug: {
            originalHost,
            forwardedHost,
            requestPathname,
            defaultLocalAppHost: DEFAULT_LOCAL_APP_HOST,
            upstreamTarget,
            upstreamPath,
          },
        })
      );
    });

    bindHttpProxyLifecycle(req, res, upstreamRequest);
    req.pipe(upstreamRequest);
  };

  const server =
    tlsCerts != null
      ? http2.createSecureServer(
          {
            cert: tlsCerts.cert,
            key: tlsCerts.key,
            allowHTTP1: true,
            maxSessionMemory: 64,
            // Vite's module graph can fan out to hundreds of requests. Let the
            // browser queue them instead of exhausting HTTP/2 session memory.
            settings: { maxConcurrentStreams: 32 },
          },
          requestListener
        )
      : http.createServer(requestListener);

  server.on('sessionError', error => {
    console.warn('[subdomain-host-proxy] HTTP/2 session failed:', error.code);
  });
  server.on('stream', stream => {
    stream.on('error', error => {
      console.warn('[subdomain-host-proxy] HTTP/2 stream failed:', error.code, stream.rstCode);
    });
  });

  server.on('upgrade', (req, socket, head) => {
    const originalHost = req.headers.host || `localhost:${LOCAL_SUBDOMAIN_PROXY_PORT}`;
    const forwardedHost = resolveLocalProxyForwardedHost(originalHost);
    const forwardedHostname = forwardedHost.replace(/:\d+$/, '').trim().toLowerCase();
    const isLocalAppProxyHost = isLocalAppProxyHostname(forwardedHostname);
    const requestPathname = req.url ? new URL(req.url, 'http://localhost').pathname : '/';
    if (isLocalDeviceApiHostname(forwardedHostname) && !developmentSquad) {
      const upstreamSocket = net.connect(LOCAL_REMOTE_ACCESS_PORT, '127.0.0.1', () => {
        const upstreamPath = resolveLocalProxyRequestPath(req.url);
        const lines = [`GET ${upstreamPath} HTTP/1.1`];
        for (const [key, value] of Object.entries(req.headers)) {
          if (!value) {
            continue;
          }
          if (key.toLowerCase() === 'host') {
            lines.push(`Host: 127.0.0.1:${LOCAL_REMOTE_ACCESS_PORT}`);
            continue;
          }
          lines.push(`${key}: ${Array.isArray(value) ? value.join(', ') : value}`);
        }
        lines.push(`x-forwarded-host: ${forwardedHost}`);
        lines.push(`x-original-host: ${originalHost}`);
        lines.push(`x-aglit-proxy-target-host: ${forwardedHost}`);
        lines.push('Connection: Upgrade');
        lines.push('Upgrade: websocket');
        lines.push('\r\n');
        upstreamSocket.write(lines.join('\r\n'));
        upstreamSocket.write(head);
        socket.pipe(upstreamSocket).pipe(socket);
      });
      bindUpgradeProxyLifecycle(socket, upstreamSocket);
      return;
    }
    const localClientHint = getLocalClientHint(req.url, req.headers);
    const prefersBundledMobileShell = localClientHint === 'mobile';
    if (
      typeof requestPathname === 'string' &&
      (requestPathname === '/' ||
        requestPathname === '/remote-access' ||
        requestPathname.startsWith('/remote-access/') ||
        requestPathname === '/employees' ||
        requestPathname.startsWith('/employees/')) &&
      !requestPathname.startsWith('/remote-access/api/') &&
      !prefersBundledMobileShell
    ) {
      const shouldForceDesktopVite = requestPathname === '/' && !isLocalAppProxyHost;
      if (!shouldForceDesktopVite) {
        logLocalSubdomainProxy(
          `[subdomain-host-proxy] keeping remote websocket surface on public-api for ${requestPathname} host=${originalHost} forwarded=${forwardedHost}`
        );
      } else {
        logLocalSubdomainProxy(
          `[subdomain-host-proxy] forcing desktop vite websocket for ${requestPathname} host=${originalHost} forwarded=${forwardedHost}`
        );
        const upstreamSocket = net.connect(LOCAL_DESKTOP_VITE_PORT, '127.0.0.1', () => {
          const upstreamPath = resolveLocalProxyRequestPath(req.url);
          const lines = [`GET ${upstreamPath} HTTP/1.1`];
          for (const [key, value] of Object.entries(req.headers)) {
            if (!value) {
              continue;
            }
            if (key.toLowerCase() === 'host') {
              lines.push(`Host: 127.0.0.1:${LOCAL_DESKTOP_VITE_PORT}`);
              continue;
            }
            if (Array.isArray(value)) {
              for (const entry of value) {
                lines.push(`${key}: ${entry}`);
              }
              continue;
            }
            lines.push(`${key}: ${value}`);
          }
          lines.push(`x-forwarded-host: ${forwardedHost}`);
          lines.push(`x-original-host: ${originalHost}`);
          lines.push('Connection: Upgrade');
          lines.push('Upgrade: websocket');
          lines.push('\r\n');
          upstreamSocket.write(lines.join('\r\n'));
          upstreamSocket.write(head);
          socket.pipe(upstreamSocket).pipe(socket);
        });
        bindUpgradeProxyLifecycle(socket, upstreamSocket);
        return;
      }
    }
    const explicitRemoteViteRequest = isExplicitRemoteViteRequest(req.url);
    const explicitDesktopViteRequest =
      isExplicitDesktopViteRawRequest(req.url) || isExplicitDesktopViteRequest(requestPathname);
    const remotePrefixedViteAssetPath = explicitRemoteViteRequest
      ? resolveLocalProxyRequestPath(req.url)
      : getRemotePrefixedViteAssetPath(requestPathname);
    const forceDesktopRemoteSurface =
      typeof requestPathname === 'string' &&
      requestPathname === '/' &&
      !prefersBundledMobileShell &&
      !isLocalAppProxyHost;
    const upstreamTarget = prefersBundledMobileShell
      ? { host: '127.0.0.1', port: LOCAL_PUBLIC_API_PORT }
      : isDesktopViteHmrPath(requestPathname)
        ? { host: '127.0.0.1', port: LOCAL_DESKTOP_VITE_PORT }
        : isAppViteHmrPath(requestPathname)
          ? { host: '127.0.0.1', port: LOCAL_APP_VITE_PORT }
          : forceDesktopRemoteSurface && !requestPathname.startsWith('/remote-access/api/')
            ? { host: '127.0.0.1', port: LOCAL_DESKTOP_VITE_PORT }
            : isLocalAppProxyHost
              ? resolveLocalAppHostUpstream(requestPathname, req.headers, req.url, req.method)
              : explicitDesktopViteRequest || remotePrefixedViteAssetPath
                ? { host: '127.0.0.1', port: LOCAL_DESKTOP_VITE_PORT }
                : { host: '127.0.0.1', port: LOCAL_SUBDOMAIN_UPSTREAM_PORT };
    if (isLocalAppProxyHost && isDesktopViteHmrPath(requestPathname)) {
      proxyNamespacedViteHmr(req, socket, head, upstreamTarget, forwardedHost);
      return;
    }
    const upstreamSocket = net.connect(upstreamTarget.port, upstreamTarget.host, () => {
      const upstreamPath = resolveLocalProxyRequestPath(req.url);
      const lines = [`GET ${upstreamPath} HTTP/1.1`];
      for (const [key, value] of Object.entries(req.headers)) {
        if (!value) {
          continue;
        }
        if (key.toLowerCase() === 'host') {
          lines.push(`host: ${upstreamTarget.host}:${upstreamTarget.port}`);
          continue;
        }
        lines.push(`${key}: ${Array.isArray(value) ? value.join(', ') : value}`);
      }
      lines.push(`x-forwarded-host: ${forwardedHost}`);
      lines.push(`x-original-host: ${originalHost}`);
      lines.push(`x-aglit-proxy-target-host: ${forwardedHost}`);
      lines.push('', '');
      upstreamSocket.write(lines.join('\r\n'));
      if (head && head.length > 0) {
        upstreamSocket.write(head);
      }
      socket.pipe(upstreamSocket).pipe(socket);
    });

    bindUpgradeProxyLifecycle(socket, upstreamSocket);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(LOCAL_SUBDOMAIN_PROXY_PORT, LOCAL_DEV_BIND_HOST, () => {
      server.off('error', reject);
      console.log(
        `${GREEN}✓ Local subdomain host proxy listening on ${LOCAL_APP_PUBLIC_PROTOCOL}://${DEFAULT_LOCAL_APP_HOST} (${LOCAL_DEV_BIND_HOST}:${LOCAL_SUBDOMAIN_PROXY_PORT}) -> ${LOCAL_SUBDOMAIN_UPSTREAM_PORT}${RESET}`
      );
      resolve(server);
    });
  });
}

function deployBundledWorkspaceDefaults() {
  if (isProdMode) {
    return;
  }
  if (process.env.AGLIT_SKIP_DEFAULT_WORKSPACE_DEPLOY === '1') {
    console.log(
      `${YELLOW}Skipping bundled workspace defaults seed (AGLIT_SKIP_DEFAULT_WORKSPACE_DEPLOY=1).${RESET}`
    );
    return;
  }

  console.log(
    `${GREEN}Bundled workspace defaults are code-exported; skipping legacy local KV workspace seed.${RESET}`
  );
}

function seedLocalModelCompanyAllowlist(children, isShuttingDown) {
  if (!isolateLocalKv) {
    return;
  }
  const packageDirectory = path.resolve(__dirname, '..', '..');
  const syncScript = path.join(
    packageDirectory,
    'scripts',
    'sync-model-company-allowlist-to-kv.mjs'
  );
  console.log(`${GREEN}Seeding signed-device model proxy authorization into local KV...${RESET}`);
  const startedAt = Date.now();
  const child = spawn(process.execPath, [syncScript, '--local'], {
    cwd: packageDirectory,
    env: process.env,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  children.add(child);
  // Seed availability is not HTTP readiness. Missing authorization records continue to be
  // denied by the existing worker middleware; never substitute permissive warmup data.
  const timeout = setTimeout(() => {
    console.warn('Local authorization seed exceeded 120s; stopping its process tree.');
    killProcessTree(child.pid, 'SIGKILL');
  }, 120_000);
  child.once('error', error => {
    console.warn(`Local authorization seed could not start: ${error.message}`);
  });
  child.once('close', code => {
    clearTimeout(timeout);
    children.delete(child);
    if (isShuttingDown()) return;
    console.log(`Local authorization seed exited (${code}) after ${Date.now() - startedAt}ms.`);
    if (code !== 0) {
      console.warn('Authorization seed failed; HTTP workers remain available. Retrying in 60s.');
      const retry = setTimeout(() => {
        if (!isShuttingDown()) seedLocalModelCompanyAllowlist(children, isShuttingDown);
      }, 60_000);
      retry.unref?.();
    }
  });
}

async function main() {
  if (useRemoteKv) {
    const missingSettings = [
      'AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY',
      'CLOUDFLARE_REALTIME_APP_ID',
      'CLOUDFLARE_REALTIME_API_TOKEN',
    ].filter(name => !process.env[name]?.trim());
    if (missingSettings.length > 0) {
      throw new Error(
        `Production-backed local development is missing: ${missingSettings.join(', ')}. ` +
          'This mode loads .env.production, not .env.development. Install the authorized ' +
          'configuration for the target devices before retrying. Existing local workers were left running.'
      );
    }
  }
  normalizeLocalStripeConfig();
  // Remote Wrangler startup can fail after an OAuth refresh expires. Check that before terminating
  // the healthy local worker; otherwise one failed production-backed test attempt takes every
  // local web/mobile route offline and leaves only a stale tunnel or fallback frame behind.
  verifyRemoteWranglerAuthentication();
  // Authentication preflight precedes ownership transfer. Local authorization KV seeding
  // runs after listeners start so a locked/slow seed cannot strand the hosted origin.
  if (!ensureSinglePublicApiDevInstance()) {
    return;
  }

  const modeLabel = isProdMode ? 'PRODUCTION DATA' : 'LOCAL (isolated KV)';
  const modeColor = isProdMode ? YELLOW : GREEN;

  console.log('='.repeat(60));
  console.log(`LOCAL DEVELOPMENT: Running Cloudflare Workers`);
  console.log(`Mode: ${modeColor}${modeLabel}${RESET}`);
  console.log('='.repeat(60));
  console.log('');
  console.log('Workers will be available at:');
  WORKERS.forEach(worker => {
    console.log(`  ${worker.color}${worker.name}${RESET}: http://localhost:${worker.port}`);
  });
  if (!isProdMode) {
    console.log(
      `  ${CYAN}subdomain-host-proxy${RESET}: ${LOCAL_APP_PUBLIC_PROTOCOL}://${DEFAULT_LOCAL_APP_HOST}`
    );
  }
  console.log('');
  if (useRemoteKv) {
    console.log(`${YELLOW}WARNING: Connected to PRODUCTION KV namespaces!${RESET}`);
    console.log(
      `${YELLOW}The worker still runs locally so device auth can reach 127.0.0.1.${RESET}`
    );
    console.log(`${YELLOW}Changes will affect real data.${RESET}`);
    console.log('');
  } else {
    console.log('Using local KV storage (persisted to .wrangler/state/dev)');
    console.log(
      'Sign in on console.aglit.app to create the local account. Default is not production data.'
    );
    console.log('');
  }
  console.log('Press Ctrl+C to stop all workers.');
  console.log('='.repeat(60));
  console.log('');

  // A port's clients can include browsers and active agent runtimes. Never kill
  // processes by port; prior owned workers are handled by the ownership lock.
  await assertDevPortsAvailable();
  if (developmentSquad) {
    await assertDevelopmentSquadForwardPortsAvailable(developmentSquad);
    registerDevelopmentSquad(
      developmentSquad,
      developmentSquadRegistry,
      PUBLIC_API_PACKAGE_ROOT,
      '.wrangler/state/dev'
    );
  }

  const children = new Set();
  let shuttingDown = false;
  let localSubdomainHostProxy = null;
  const stopSquadTransports = developmentSquad
    ? startDevelopmentSquadTransports(
        developmentSquad,
        LOCAL_PUBLIC_API_PORT,
        LOCAL_SUBDOMAIN_PROXY_PORT
      )
    : () => {};
  process.once('exit', stopSquadTransports);

  const workerHealth = new Map();
  const startManagedWorker = worker => {
    const child = startWorker(worker);
    children.add(child);
    workerHealth.set(worker.port, {
      spawnedAt: Date.now(),
      consecutiveFailures: 0,
      recycling: false,
      child,
      worker,
    });

    child.once('close', () => {
      children.delete(child);
      const current = workerHealth.get(worker.port);
      if (current?.child === child) workerHealth.delete(worker.port);
      if (shuttingDown) {
        return;
      }
      // A worker restart must not tear down the stable console.aglit.app host proxy or healthy workers.
      const restartDelayMs = 2_000;
      console.warn(
        `${worker.color}[${worker.name}]${RESET} Restarting local worker in ${restartDelayMs}ms.`
      );
      const restartTimer = setTimeout(() => {
        if (!shuttingDown) {
          startManagedWorker(worker);
        }
      }, restartDelayMs);
      restartTimer.unref?.();
    });
    return child;
  };

  const healthTimer = setInterval(
    async () => {
      if (shuttingDown) return;
      for (const [port, record] of workerHealth) {
        if (record.recycling || !record.child || record.child.exitCode !== null) continue;
        const probe = await probeListener({
          port,
          path: '/health',
          timeoutMs: Number.parseInt(process.env.AGLIT_DEV_LISTENER_PROBE_MS || '2500', 10),
        });
        if (shuttingDown || !workerHealth.has(port) || workerHealth.get(port) !== record) continue;
        const decision = noteWorkerProbe(record, probe, Date.now(), {
          minAgeMs: Number.parseInt(process.env.AGLIT_DEV_WORKER_RECYCLE_MIN_AGE_MS || '90000', 10),
          failuresRequired: Number.parseInt(
            process.env.AGLIT_DEV_WORKER_RECYCLE_FAILURES || '2',
            10
          ),
        });
        record.consecutiveFailures = decision.consecutiveFailures;
        if (!decision.recycle) continue;
        record.recycling = true;
        console.warn(
          `${record.worker.color}[${record.worker.name}]${RESET} Port ${port} is accepting connections without answering /health. Recycling that worker.`
        );
        killProcessTree(record.child.pid);
      }
    },
    Number.parseInt(process.env.AGLIT_DEV_WORKER_HEALTH_INTERVAL_MS || '20000', 10)
  );
  healthTimer.unref?.();

  WORKERS.forEach(startManagedWorker);
  localSubdomainHostProxy = await startLocalSubdomainHostProxy();
  if (!isProdMode) {
    console.log('');
    deployBundledWorkspaceDefaults();
    console.log('');
  }

  // Handle graceful shutdown
  process.on('SIGINT', () => {
    shuttingDown = true;
    stopSquadTransports();
    console.log('\nShutting down workers...');
    localSubdomainHostProxy.close();
    children.forEach(child => {
      killProcessTree(child.pid);
    });
    clearPublicApiDevLock();
    process.exit(0);
  });

  process.on('SIGTERM', () => {
    shuttingDown = true;
    stopSquadTransports();
    console.log('\nShutting down workers...');
    localSubdomainHostProxy.close();
    children.forEach(child => {
      killProcessTree(child.pid);
    });
    clearPublicApiDevLock();
    process.exit(0);
  });

  seedLocalModelCompanyAllowlist(children, () => shuttingDown);
}

main().catch(error => {
  clearPublicApiDevLock();
  fs.writeSync(2, `\nDev server failed: ${error.message}\n`);
  process.exit(1);
});

process.on('exit', () => {
  clearPublicApiDevLock();
});
