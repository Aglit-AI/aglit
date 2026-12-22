import type { GmailSendEnv } from '../worker/gmail-send-service';

/** Installation policy is explicit. Missing enterprise credentials never change hosted policy. */
export type DeploymentEnv = GmailSendEnv & {
  ENVIRONMENT?: string;
  AGLIT_DEPLOYMENT_MODE?: string;
  AGLIT_BILLING_PROVIDER?: string;
  AGLIT_APP_ORIGIN?: string;
  AGLIT_PRIVATE_DEV_ACCOUNT_CONFIG?: string;
  AGLIT_AUTH_ALLOW_LOOPBACK_HTTP?: string;
  AGLIT_AUTH_BUILTIN_PROVIDERS?: string;
  AGLIT_AUTH_PROVIDERS?: string;
  AGLIT_SELF_HOSTED_LOGIN_DOMAINS?: string;
  AGLIT_ACCOUNT_CLIENT_ORIGINS?: string;
  SESSION_HMAC_SECRET?: string;
  AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?: string;
  GOOGLE_LOGIN_CLIENT_ID?: string;
  GOOGLE_LOGIN_CLIENT_SECRET?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_WEB_PRO_PRICE_ID?: string;
  STRIPE_PRO_PRICE_ID?: string;
};
export const BUILTIN_AUTH_IDS = ['email', 'google', 'apple', 'facebook', 'microsoft', 'x'] as const;
export type BuiltinAuthId = typeof BUILTIN_AUTH_IDS[number];
export type OidcConfig = {
  id: string; type: 'oidc'; displayName: string; iconUrl?: string; issuer: string; clientId: string;
  clientSecretEnv?: string; tokenEndpointAuthMethod?: 'none' | 'client_secret_basic' | 'client_secret_post'; trustedEndpointOrigins?: string[];
};
export function secureAuthUrl(value: string, allowLoopback: boolean): URL {
  const url = new URL(value);
  if (url.username || url.password || url.hash ||
      (url.protocol !== 'https:' && !(allowLoopback && url.protocol === 'http:' &&
        ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) throw Error('HTTPS auth URL required');
  return url;
}
export function deploymentPolicy(env: DeploymentEnv) {
  const mode = env.AGLIT_DEPLOYMENT_MODE ?? 'hosted';
  if (mode !== 'hosted' && mode !== 'self-hosted') throw Error('Invalid AGLIT_DEPLOYMENT_MODE');
  const selfHosted = mode === 'self-hosted';
  const billing = env.AGLIT_BILLING_PROVIDER ?? (selfHosted ? 'disabled' : 'stripe');
  if (!['stripe', 'disabled'].includes(billing) || (!selfHosted && billing !== 'stripe'))
    throw Error('Hosted Aglit requires Stripe billing');
  const allowLoopback = selfHosted && env.AGLIT_AUTH_ALLOW_LOOPBACK_HTTP === '1';
  if (env.AGLIT_AUTH_ALLOW_LOOPBACK_HTTP !== undefined && !['0','1'].includes(env.AGLIT_AUTH_ALLOW_LOOPBACK_HTTP) ||
      env.AGLIT_AUTH_ALLOW_LOOPBACK_HTTP === '1' && !selfHosted) throw Error('Loopback auth is self-hosted only');
  let builtinIds = env.AGLIT_AUTH_BUILTIN_PROVIDERS === undefined
    ? (selfHosted ? [] : [...BUILTIN_AUTH_IDS])
    : env.AGLIT_AUTH_BUILTIN_PROVIDERS.split(',').map(value => value.trim()).filter(Boolean);
  if (new Set(builtinIds).size !== builtinIds.length || builtinIds.some(id => !BUILTIN_AUTH_IDS.includes(id as BuiltinAuthId)))
    throw Error('Invalid AGLIT_AUTH_BUILTIN_PROVIDERS');
  if (!selfHosted && !builtinIds.includes('google')) throw Error('Hosted Aglit requires Google login');
  // Discovery lists only providers that can sign in. Hosted installations and local Dev omit
  // optional social adapters with no registration; a self-hosted list stays as written, so
  // installation validation still reports what it is missing.
  const development = env.ENVIRONMENT === 'development';
  if (development || !selfHosted) {
    const values = env as Record<string, unknown>;
    const configured = (...keys: string[]) => keys.some(key => typeof values[key] === 'string' && (values[key] as string).trim());
    builtinIds = builtinIds.filter(id =>
      // Legacy Dev aliases (app.aglit.app) keep their original settings, which
      // have no Google registration; only dev.aglit.ai receives the Dev clients.
      // Outside Dev, Google stays listed so a missing registration fails validation.
      (id !== 'google' || !development || (configured('GOOGLE_LOGIN_CLIENT_ID') && configured('GOOGLE_LOGIN_CLIENT_SECRET'))) &&
      (id !== 'facebook' || (configured('FACEBOOK_LOGIN_APP_ID') && configured('FACEBOOK_LOGIN_APP_SECRET')) ||
        (configured('FACEBOOK_APP_ID') && configured('FACEBOOK_APP_SECRET'))) &&
      (id !== 'microsoft' || configured('MICROSOFT_LOGIN_CLIENT_ID', 'MICROSOFT_CLIENT_ID', 'AZURE_CLIENT_ID')) &&
      (id !== 'x' || configured('X_CLIENT_ID') || (configured('X_CONSUMER_KEY') && configured('X_CONSUMER_SECRET'))));
  }
  let oidc: OidcConfig[] = [];
  if (env.AGLIT_AUTH_PROVIDERS) {
    let parsed: unknown;
    try { parsed = JSON.parse(env.AGLIT_AUTH_PROVIDERS); }
    catch { throw Error('Invalid AGLIT_AUTH_PROVIDERS JSON'); }
    if (!Array.isArray(parsed) || parsed.length > 16 || !selfHosted) throw Error('Custom auth requires self-hosted mode');
    const ids = new Set<string>(builtinIds);
    oidc = parsed.map(value => {
      if (!value || typeof value !== 'object' || Array.isArray(value) ||
          Object.keys(value).some(key => !['id','type','displayName','iconUrl','issuer','clientId','clientSecretEnv','tokenEndpointAuthMethod','trustedEndpointOrigins'].includes(key)) ||
          value.type !== 'oidc' || typeof value.id !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(value.id) ||
          BUILTIN_AUTH_IDS.includes(value.id) || ids.has(value.id) ||
          typeof value.displayName !== 'string' || !value.displayName.trim() || value.displayName.length > 80 ||
          typeof value.clientId !== 'string' || !value.clientId.trim() || value.clientId.length > 512 ||
          typeof value.issuer !== 'string') throw Error('Invalid OIDC provider configuration');
      if (value.iconUrl !== undefined) {
        if (typeof value.iconUrl !== 'string' || value.iconUrl.length > 2048) throw Error('Invalid provider icon URL');
        const icon = secureAuthUrl(value.iconUrl, allowLoopback);
        if (icon.search || icon.hash) throw Error('Provider icon URL cannot contain a query or fragment');
      }
      const issuer = secureAuthUrl(value.issuer, allowLoopback);
      if (issuer.search) throw Error('OIDC issuer must not contain a query');
      if (value.clientSecretEnv !== undefined && (typeof value.clientSecretEnv !== 'string' ||
          !/^[A-Z][A-Z0-9_]{0,127}$/.test(value.clientSecretEnv))) throw Error('Invalid OIDC secret binding');
      if (value.tokenEndpointAuthMethod !== undefined && !['none','client_secret_basic','client_secret_post'].includes(value.tokenEndpointAuthMethod) ||
          value.tokenEndpointAuthMethod === 'none' && value.clientSecretEnv ||
          value.tokenEndpointAuthMethod && value.tokenEndpointAuthMethod !== 'none' && !value.clientSecretEnv)
        throw Error('Invalid OIDC token endpoint authentication');
      if (value.trustedEndpointOrigins !== undefined && (!Array.isArray(value.trustedEndpointOrigins) ||
          value.trustedEndpointOrigins.length > 8 || value.trustedEndpointOrigins.some((origin: unknown) =>
            typeof origin !== 'string' || secureAuthUrl(origin, allowLoopback).origin !== origin)))
        throw Error('Invalid OIDC endpoint origins');
      ids.add(value.id);
      return value as OidcConfig;
    });
  }
  if (selfHosted && !builtinIds.length && !oidc.length) throw Error('Self-hosted deployment requires an auth provider');
  const loginDomains = (env.AGLIT_SELF_HOSTED_LOGIN_DOMAINS ?? '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
  if ((!selfHosted && loginDomains.length) || loginDomains.some(value => !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/.test(value)))
    throw Error('Invalid self-hosted login domains');
  let clientOrigins:string[]=[];
  if(env.AGLIT_ACCOUNT_CLIENT_ORIGINS){const value=JSON.parse(env.AGLIT_ACCOUNT_CLIENT_ORIGINS);if(!selfHosted||!Array.isArray(value)||value.length>16||value.some(o=>typeof o!=='string'||secureAuthUrl(o,allowLoopback).origin!==o))throw Error('Invalid account client origins');clientOrigins=value;}
  return { mode, selfHosted, billing, allowLoopback, builtinIds, oidc, loginDomains, clientOrigins };

}
/** Operator-owned installation domains admit only a provider-verified new human
 * account. Existing account linking, team/device grants and hosted invites stay separate. */
export function selfHostedIdentityProvisioningAllowed(env: DeploymentEnv, email: string, emailVerified: boolean): boolean {
  const policy = deploymentPolicy(env);
  if (!policy.selfHosted || !emailVerified) return false;
  const normalized = email.trim().toLowerCase();
  const separator = normalized.lastIndexOf('@');
  return separator > 0 && policy.loginDomains.includes(normalized.slice(separator + 1));
}

export function validateDeploymentEnvironment(env: DeploymentEnv): string[] {
  const policy = deploymentPolicy(env);
  const required: string[] = [];
  if (policy.selfHosted || !env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY) required.push('SESSION_HMAC_SECRET');
  if (policy.selfHosted) required.push('AGLIT_APP_ORIGIN');
  if (policy.builtinIds.includes('google')) required.push('GOOGLE_LOGIN_CLIENT_ID', 'GOOGLE_LOGIN_CLIENT_SECRET');
  if (policy.billing === 'stripe') required.push('STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET');
  const values = env as Record<string, unknown>;
  const alternatives: string[][] = [];
  if (policy.selfHosted && policy.builtinIds.includes('apple')) alternatives.push(['APPLE_CLIENT_ID','APPLE_BUNDLE_ID']);
  if (policy.selfHosted && policy.builtinIds.includes('facebook')) {
    alternatives.push(['FACEBOOK_LOGIN_APP_ID','FACEBOOK_APP_ID']);
    alternatives.push(['FACEBOOK_LOGIN_APP_SECRET','FACEBOOK_APP_SECRET']);
  }
  if (policy.selfHosted && policy.builtinIds.includes('microsoft')) alternatives.push(['MICROSOFT_LOGIN_CLIENT_ID','MICROSOFT_CLIENT_ID','AZURE_CLIENT_ID']);
  if (policy.selfHosted && policy.builtinIds.includes('x') && !(values.X_CONSUMER_KEY && values.X_CONSUMER_SECRET)) required.push('X_CLIENT_ID');

  for (const config of policy.oidc) if (config.clientSecretEnv) required.push(config.clientSecretEnv);
  const missing = required.filter(key => typeof values[key] !== 'string' || !(values[key] as string).trim());
  for (const group of alternatives) if (!group.some(key=>typeof values[key] === 'string' && (values[key] as string).trim())) missing.push(group.join(' or '));
  if (policy.selfHosted && env.SESSION_HMAC_SECRET && env.SESSION_HMAC_SECRET.length < 32) missing.push('SESSION_HMAC_SECRET (at least 32 characters)');
  if (policy.billing === 'stripe' && !(env.STRIPE_WEB_PRO_PRICE_ID || env.STRIPE_PRO_PRICE_ID)) missing.push('STRIPE_WEB_PRO_PRICE_ID');
  if (env.AGLIT_APP_ORIGIN) {
    const url = secureAuthUrl(env.AGLIT_APP_ORIGIN, policy.allowLoopback);
    if (url.origin !== env.AGLIT_APP_ORIGIN) throw Error('AGLIT_APP_ORIGIN must be an origin');
  }
  return [...new Set(missing)];
}

/** A configured installation is an app host, never an inferred vanity tenant. */
export function isConfiguredInstallationHostname(hostname: string, env: DeploymentEnv): boolean {
  if (!env.AGLIT_APP_ORIGIN) return false;
  return secureAuthUrl(env.AGLIT_APP_ORIGIN, deploymentPolicy(env).allowLoopback).hostname === hostname.toLowerCase();
}


/** Dev/staging are independent account origins even though they share aglit.ai. */
export function isSameHostedEnvironmentOrigin(origin: string, env: Pick<DeploymentEnv, 'ENVIRONMENT' | 'AGLIT_APP_ORIGIN'> & { DOMAIN_NAME?: string }): boolean {
  try {
    const url = new URL(origin);
    if (url.origin !== origin || url.username || url.password) return false;
    const namespace = (hostname: string): 'dev' | 'staging' | null =>
      hostname === 'dev.aglit.ai' || hostname.endsWith('.dev.aglit.ai') ? 'dev'
        : hostname === 'staging.aglit.ai' || hostname.endsWith('.staging.aglit.ai') ? 'staging' : null;
    const configuredHost = env.AGLIT_APP_ORIGIN ? new URL(env.AGLIT_APP_ORIGIN).hostname : env.DOMAIN_NAME || '';
    const environment = namespace(configuredHost) || (env.ENVIRONMENT === 'staging' ? 'staging'
      : env.ENVIRONMENT === 'development' && env.DOMAIN_NAME === 'aglit.app' ? 'dev' : null);
    const caller = namespace(url.hostname);
    if (!environment) return caller === null;
    if (caller) return caller === environment && url.protocol === 'https:';
    if (environment === 'staging') return false;
    // Preserve original private Dev and local compiler/browser surfaces only.
    return url.protocol === 'https:' && (url.hostname === 'aglit.app' || url.hostname.endsWith('.aglit.app')) ||
      ['http:', 'https:'].includes(url.protocol) && (['localhost', '127.0.0.1', '10.0.2.2', '[::1]'].includes(url.hostname) || url.hostname.endsWith('.localhost'));
  } catch { return false; }
}

export function isAccountBrowserOrigin(installationOrigin: string, caller?: string): caller is string {
  if (!installationOrigin.startsWith('https:') || !caller) return false;
  return caller === installationOrigin ||
    installationOrigin === 'https://staging.aglit.ai' && caller === 'https://console.staging.aglit.ai' ||
    installationOrigin === 'https://dev.aglit.ai' && caller === 'https://console.dev.aglit.ai';
}
