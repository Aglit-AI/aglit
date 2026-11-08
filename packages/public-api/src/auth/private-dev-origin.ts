/** Exact additive Dev alias; legacy requests keep their existing account configuration. */
type PrivateDevEnv = { ENVIRONMENT?: string; AGLIT_PRIVATE_DEV_ACCOUNT_CONFIG?: string };
const publicFields = ['GOOGLE_LOGIN_CLIENT_ID', 'GOOGLE_LOGIN_IOS_CLIENT_ID', 'GOOGLE_CLIENT_ID', 'GOOGLE_IOS_CLIENT_ID'] as const;
const secretFields = ['GOOGLE_LOGIN_CLIENT_SECRET', 'GOOGLE_CLIENT_SECRET'] as const;
export function privateDevOriginEnv<T extends PrivateDevEnv>(request: Request, env: T): T {
  if (env.ENVIRONMENT !== 'development') return env;
  const url = new URL(request.url);
  const forwarded = request.headers.get('x-forwarded-host')?.toLowerCase();
  // The private TLS gateway overwrites this header from its admitted request
  // Host. Wrangler's local-upstream rewrites request.url to dev.aglit.ai even
  // for legacy console.aglit.app traffic, so its synthetic URL must not win.
  const host = forwarded ?? url.host.toLowerCase();
  if (host !== 'dev.aglit.ai' && host !== 'dev.aglit.ai:443') return env;
  let config: Record<string, unknown>;
  try {config = JSON.parse(env.AGLIT_PRIVATE_DEV_ACCOUNT_CONFIG || '');}
  catch {throw Error('Private Dev alias account configuration unavailable');}
  const fields = [...publicFields, ...secretFields];
  if (!config || typeof config !== 'object' || Array.isArray(config) || Object.keys(config).length !== fields.length ||
      Object.keys(config).some(key => !fields.includes(key as typeof fields[number])) ||
      publicFields.some(key => typeof config[key] !== 'string' || !/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(config[key] as string)) ||
      secretFields.some(key => typeof config[key] !== 'string' || !(config[key] as string).length || (config[key] as string).length > 512)) throw Error('Invalid private Dev alias account configuration');
  return {...env, ...config, DOMAIN_NAME: 'dev.aglit.ai', AGLIT_APP_ORIGIN: 'https://dev.aglit.ai',
    // Preserve existing TLS-covered logical device/demo aliases; Console uses scoped paths.
    DEV_APP_HOST: 'dev.aglit.ai',
    APPLE_CLIENT_ID: 'ai.aglit.signin', APPLE_BUNDLE_ID: 'ai.aglit.mobile.dev'};
}
