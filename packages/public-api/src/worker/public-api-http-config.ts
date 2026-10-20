const HTTP_CONFIG_KEYS = new Set([
  'GOOGLE_CLIENT_ID', 'GOOGLE_IOS_CLIENT_ID', 'GOOGLE_ANDROID_CLIENT_ID',
  'GOOGLE_LOGIN_CLIENT_ID', 'GOOGLE_LOGIN_IOS_CLIENT_ID', 'GOOGLE_LOGIN_ANDROID_CLIENT_ID',
  'FACEBOOK_APP_ID', 'APPLE_CLIENT_ID', 'APPLE_BUNDLE_ID', 'APPLE_TEAM_ID', 'APPLE_KEY_ID',
  'STRIPE_PRO_PRICE_ID', 'STRIPE_BUSINESS_PRICE_ID', 'STRIPE_ENTERPRISE_PRICE_ID',
  'PUBLIC_API_DESKTOP_RELEASE_STORAGE', 'PUBLIC_API_DESKTOP_RELEASE_ALLOW_GITHUB_FALLBACK',
  'PUBLIC_API_CUSTOMER_RELEASE_STORAGE',
  'MODEL_WORKER_BASE_URL', 'MODEL_WORKER_RESOLVE_OVERRIDE',
]);

/** Expand non-secret HTTP settings before any public API middleware reads them. */
export function unpackPublicApiHttpConfig<T extends object>(env: T): T {
  const configured = (env as T & { PUBLIC_API_HTTP_CONFIG?: unknown }).PUBLIC_API_HTTP_CONFIG;
  // Existing deployments and local stacks can keep the individual bindings.
  if (configured === undefined) return env;
  if (!configured || typeof configured !== 'object' || Array.isArray(configured)) {
    throw new Error('Invalid Public API HTTP configuration');
  }
  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(configured)) {
    if (!HTTP_CONFIG_KEYS.has(key) || typeof value !== 'string') {
      throw new Error('Invalid Public API HTTP configuration');
    }
    values[key] = value;
  }
  // Explicit bindings retain precedence. Credentials and state bindings are never
  // unpacked or cached, and shared Durable Object settings remain individual vars.
  return Object.assign({}, values, env);
}
