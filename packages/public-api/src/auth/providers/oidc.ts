import { createHash, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, customFetch, jwtVerify, errors, type JWTPayload } from 'jose';
import { secureAuthUrl, type DeploymentEnv, type OidcConfig } from '../deployment';
import { AuthProviderError, type AccountAuthProvider } from '../provider-spi';

type Discovery = { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string; token_endpoint_auth_methods_supported?: string[] };
const discoveries = new Map<string, { expires: number; value: Discovery }>();
const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
export function sameSecret(a: string, b: string): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}
async function boundedFetch(url: string | URL, init: RequestInit = {}): Promise<Response> {
  // Workerd supports manual redirects. Any redirect is rejected below; issuer
  // credentials and discovery trust never follow to another destination.
  const response = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(10000) });
  if (!response.ok) { await response.body?.cancel(); throw new AuthProviderError('oidc_upstream_rejected'); }
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  if (!reader) throw new AuthProviderError('oidc_invalid_response');
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 131072) throw new AuthProviderError('oidc_response_too_large');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return new Response(Buffer.concat(chunks), { status: response.status, headers: response.headers });
}
function boundedCache<T>(map: Map<string, T>, key: string, value: T): T {
  if (map.size >= 32) map.delete(map.keys().next().value!);
  map.set(key, value); return value;
}
export function createOidcAuthProvider(config: OidcConfig, env: DeploymentEnv, allowLoopback: boolean): AccountAuthProvider {
  const authentication = config.tokenEndpointAuthMethod ?? (config.clientSecretEnv ? 'client_secret_basic' : 'none');
  const issuerUrl = secureAuthUrl(config.issuer, allowLoopback);
  const origins = new Set([issuerUrl.origin, ...(config.trustedEndpointOrigins ?? [])]);
  const endpoint = (value: unknown): string => {
    if (typeof value !== 'string') throw new AuthProviderError('oidc_invalid_discovery');
    const url = secureAuthUrl(value, allowLoopback);
    if (!origins.has(url.origin)) throw new AuthProviderError('oidc_untrusted_endpoint');
    return url.href;
  };
  const discovery = async (): Promise<Discovery> => {
    const cacheKey = JSON.stringify([config.issuer, [...origins], authentication]);
    const cached = discoveries.get(cacheKey);
    if (cached && cached.expires > Date.now()) return cached.value;
    const value = await (await boundedFetch(config.issuer.replace(/\/$/, '') + '/.well-known/openid-configuration')).json() as Discovery;
    if (value.issuer !== config.issuer) throw new AuthProviderError('oidc_issuer_mismatch');
    const supported = value.token_endpoint_auth_methods_supported ?? ['client_secret_basic'];
    if (!Array.isArray(supported) || !supported.includes(authentication)) throw new AuthProviderError('oidc_token_auth_method_not_supported',503);
    const verified = { issuer: config.issuer, authorization_endpoint: endpoint(value.authorization_endpoint),
      token_endpoint: endpoint(value.token_endpoint), jwks_uri: endpoint(value.jwks_uri) };
    boundedCache(discoveries, cacheKey, { value: verified, expires: Date.now() + 300000 });
    return verified;
  };
  return {
    id: config.id, displayName: config.displayName, ...(config.iconUrl ? {iconUrl: config.iconUrl} : {}), protocol: 'oidc',
    async authorizationUrl(input) {
      const metadata = await discovery();
      const url = new URL(metadata.authorization_endpoint);
      url.search = new URLSearchParams({ client_id: config.clientId, response_type: 'code', scope: 'openid email profile',
        redirect_uri: input.redirectUri, state: input.state, nonce: input.nonce,
        code_challenge: input.codeChallenge, code_challenge_method: 'S256' }).toString();
      return url.href;
    },
    async authenticate(input) {
      if (input.flow !== 'authorization-code' || !input.code || !input.nonce ||
          !/^[A-Za-z0-9._~-]{43,128}$/.test(input.codeVerifier)) throw new AuthProviderError('oidc_invalid_transaction', 400);
      const metadata = await discovery();
      const body = new URLSearchParams({ grant_type: 'authorization_code', code: input.code,
        client_id: config.clientId, redirect_uri: input.redirectUri, code_verifier: input.codeVerifier });
      const headers: Record<string,string> = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
      if (config.clientSecretEnv) {
        const secret = (env as Record<string, unknown>)[config.clientSecretEnv];
        if (typeof secret !== 'string' || !secret.trim()) throw new AuthProviderError('oidc_not_configured', 503);
        if (authentication === 'client_secret_post') body.set('client_secret', secret);
        else {
          const form = (value: string) => new URLSearchParams({v:value}).toString().slice(2);
          headers.Authorization = 'Basic ' + Buffer.from(form(config.clientId) + ':' + form(secret)).toString('base64');
          body.delete('client_id');
        }
      }
      const tokens = await (await boundedFetch(metadata.token_endpoint, { method: 'POST',
        headers, body })).json() as Record<string, unknown>;
      if (typeof tokens.id_token !== 'string' || tokens.id_token.length > 32768) throw new AuthProviderError('oidc_id_token_required');
      let jwks = keySets.get(metadata.jwks_uri);
      if (!jwks) jwks = boundedCache(keySets, metadata.jwks_uri, createRemoteJWKSet(new URL(metadata.jwks_uri), {
        [customFetch]: (url, init) => boundedFetch(url, init as RequestInit), timeoutDuration: 10000,
      }));
      let payload: JWTPayload;
      try {
        ({payload} = await jwtVerify(tokens.id_token, jwks, {
        issuer: config.issuer, audience: config.clientId, algorithms: ['RS256', 'ES256'],
        requiredClaims: ['iss', 'sub', 'aud', 'iat', 'exp', 'nonce', 'email'], maxTokenAge: '10m', clockTolerance: 30,
        }));
      } catch (error) {
        if (error instanceof AuthProviderError) throw error;
        throw new AuthProviderError(error instanceof errors.JOSEError ? 'oidc_invalid_identity' : 'oidc_verification_unavailable',
          error instanceof errors.JOSEError ? 401 : 503);
      }
      if (typeof payload.nonce !== 'string' || !sameSecret(payload.nonce, input.nonce) ||
          (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== config.clientId) ||
          (payload.azp !== undefined && payload.azp !== config.clientId)) throw new AuthProviderError('oidc_claim_mismatch');
      if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 512 ||
          typeof payload.email !== 'string' || payload.email.length > 320 ||
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email) || payload.email_verified !== true)
        throw new AuthProviderError('oidc_verified_email_required');
      if (payload.at_hash !== undefined) {
        if (typeof tokens.access_token !== 'string' || typeof payload.at_hash !== 'string' ||
            !sameSecret(payload.at_hash, createHash('sha256').update(tokens.access_token).digest().subarray(0,16).toString('base64url')))
          throw new AuthProviderError('oidc_access_token_mismatch');
      }
      // Identity-provider tokens stay at this boundary. They are not Aglit API,
      // model-provider or device credentials and are never sent to the browser.
      return { provider: 'oidc', userId: createHash('sha256').update(JSON.stringify([config.issuer, payload.sub])).digest('hex'),
        userEmail: payload.email.trim().toLowerCase(), emailVerified: true, authority: {issuer: config.issuer, subject: payload.sub},
        firstName: typeof payload.given_name === 'string' ? payload.given_name.slice(0,128) : '',
        lastName: typeof payload.family_name === 'string' ? payload.family_name.slice(0,128) : '', tokenExpiresAt: payload.exp };
    },
  };
}
