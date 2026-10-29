import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { createServer } from 'node:http';

// The official Grok client uses this public client and a random loopback port:
// https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-login/src/oidc/login.rs
// Keep its client ID aligned with the pinned helper, which owns token refresh.
const issuer = 'https://auth.x.ai';
const clientId = 'b1a00492-073a-47ea-816f-4c329264a828';
const authorizationEndpoint = issuer + '/oauth2/authorize';
const tokenEndpoint = issuer + '/oauth2/token';
const jwksUri = issuer + '/.well-known/jwks.json';
// Match the helper's existing inference scope; no conversation/workspace grant.
const scope = 'openid profile email offline_access grok-cli:access api:access';
const failure = () => new Error('Grok browser sign-in did not complete');
const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const token = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 65536 && !/[\x00-\x20\x7f]/.test(value);

/** Native-only browser login. No device grant, imported session, renderer-selected
 * endpoint, second refresh loop or token-bearing browser page is involved. */
export async function startGrokBrowserOAuth(deps: {
  signal: AbortSignal;
  assertOwner(): Promise<unknown>;
  persistCredential(auth: Buffer): Promise<void>;
}) {
  const lifetime = new AbortController();
  let active = true, starting = true, status: 'waiting' | 'connected' | 'failed' = 'waiting';
  let submitted = false, pending: Promise<void> | undefined, closing: Promise<void> | undefined;
  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(32).toString('base64url'), nonce = randomBytes(32).toString('base64url');
  const live = async () => {
    if (!active || deps.signal.aborted || lifetime.signal.aborted) throw failure();
    await deps.assertOwner();
    if (!active || deps.signal.aborted || lifetime.signal.aborted) throw failure();
  };
  const json = async (url: string, init: RequestInit = {}) => {
    await live();
    const response = await fetch(url, { ...init, redirect: 'error',
      signal: AbortSignal.any([deps.signal, lifetime.signal, AbortSignal.timeout(15000)]) });
    const chunks: Buffer[] = []; let size = 0;
    const reader = response.body?.getReader();
    try {
      if (!response.ok || !reader || Number(response.headers.get('content-length') ?? 0) > 1048576) throw failure();
      for (;;) {
        const next = await reader.read(); if (next.done) break;
        size += next.value.byteLength; if (size > 1048576) throw failure();
        chunks.push(Buffer.from(next.value));
      }
      const bytes = Buffer.concat(chunks);
      try { const value = object(JSON.parse(bytes.toString('utf8'))); if (!value) throw failure(); return value; }
      finally { bytes.fill(0); }
    } finally { for (const bytes of chunks) bytes.fill(0); await reader?.cancel().catch(() => undefined); }
  };
  const identity = async (idToken: string) => {
    const parts = idToken.split('.');
    if (parts.length !== 3 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) throw failure();
    const header = object(JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')));
    const claims = object(JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')));
    // xAI currently publishes ES256 ID tokens. Reject algorithm/key confusion.
    if (!header || header.alg !== 'ES256' || typeof header.kid !== 'string' || !header.kid || header.kid.length > 256 ||
        header.crit !== undefined || header.jku !== undefined || header.jwk !== undefined || header.x5u !== undefined || !claims) throw failure();
    const keys = (await json(jwksUri)).keys;
    if (!Array.isArray(keys) || keys.length > 32) throw failure();
    const matches = keys.map(object).filter(key => key?.kid === header.kid);
    const key = matches.length === 1 ? matches[0] : null;
    if (!key || key.kty !== 'EC' || key.crv !== 'P-256' || key.alg !== 'ES256' || key.use !== 'sig' ||
        typeof key.x !== 'string' || typeof key.y !== 'string' || key.d !== undefined ||
        !verify('sha256', Buffer.from(parts[0] + '.' + parts[1]),
          { key: createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: key.x, y: key.y }, format: 'jwk' }), dsaEncoding: 'ieee-p1363' },
          Buffer.from(parts[2], 'base64url'))) throw failure();
    const now = Date.now() / 1000;
    const audiences = typeof claims.aud === 'string' ? [claims.aud] : claims.aud;
    if (claims.iss !== issuer || !Array.isArray(audiences) || !audiences.every(audience => typeof audience === 'string') ||
        !audiences.includes(clientId) || audiences.length > 1 && claims.azp !== clientId ||
        claims.azp !== undefined && claims.azp !== clientId ||
        claims.nonce !== nonce || typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp <= now ||
        typeof claims.iat !== 'number' || !Number.isFinite(claims.iat) || claims.iat > now + 60 ||
        claims.nbf !== undefined && (typeof claims.nbf !== 'number' || !Number.isFinite(claims.nbf) || claims.nbf > now + 60) ||
        typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 512 || /[\x00-\x1f\x7f]/.test(claims.sub)) throw failure();
    return { sub: claims.sub, ...(typeof claims.email === 'string' && claims.email.length <= 512 &&
      !/[\x00-\x1f\x7f]/.test(claims.email) ? { email: claims.email } : {}) };
  };
  let redirectUri: string;
  const server = createServer((request, response) => {
    response.setHeader('cache-control', 'no-store');
    response.setHeader('referrer-policy', 'no-referrer');
    response.setHeader('content-type', 'text/plain; charset=utf-8');
    response.setHeader('x-content-type-options', 'nosniff');
    const send = (code: number, message: string) => {
      if (!response.destroyed && !response.writableEnded) { response.writeHead(code); response.end(message); }
    };
    // The official account page completes login with a loopback fetch. Its
    // private-network preflight must succeed without allowing arbitrary sites
    // to read the callback or expanding this listener beyond loopback.
    const origin = request.headers.origin;
    if (origin !== undefined && !['https://accounts.x.ai', 'https://auth.x.ai'].includes(origin)) {
      send(403, 'OAuth origin unavailable'); return;
    }
    if (origin) {
      response.setHeader('access-control-allow-origin', origin);
      response.setHeader('vary', 'Origin');
    }
    if (request.method === 'OPTIONS') {
      if (!active || !origin || request.headers.host !== new URL(redirectUri).host ||
          request.headers['access-control-request-method'] !== 'GET' ||
          request.headers['access-control-request-headers'] !== undefined) {
        send(403, 'OAuth preflight unavailable'); return;
      }
      response.setHeader('access-control-allow-methods', 'GET');
      if (request.headers['access-control-request-private-network'] === 'true')
        response.setHeader('access-control-allow-private-network', 'true');
      send(204, ''); return;
    }
    let callback: URL;
    try { callback = new URL(request.url ?? '/', redirectUri); }
    catch { send(400, 'Invalid OAuth callback'); return; }
    const receivedState = callback.searchParams.get('state') ?? '';
    const code = callback.searchParams.get('code'), error = callback.searchParams.get('error');
    if (!active || deps.signal.aborted || lifetime.signal.aborted || request.method !== 'GET' ||
        (request.url?.length ?? 0) > 16384 || request.headers.host !== new URL(redirectUri).host ||
        callback.origin !== new URL(redirectUri).origin || callback.pathname !== '/callback' ||
        [...callback.searchParams.keys()].some(key => !['code', 'state', 'iss', 'error', 'error_description', 'error_uri', 'scope'].includes(key) ||
          callback.searchParams.getAll(key).length !== 1) ||
        !/^[A-Za-z0-9_-]{43}$/.test(receivedState) || !timingSafeEqual(Buffer.from(receivedState), Buffer.from(state)) ||
        callback.searchParams.has('iss') && callback.searchParams.get('iss') !== issuer ||
        Boolean(code) === Boolean(error) || code && !token(code)) {
      send(400, 'Invalid OAuth callback'); return;
    }
    if (submitted) { send(409, 'This sign-in has already been received. Return to Aglit.'); return; }
    submitted = true;
    if (error) { status = 'failed'; send(400, 'Sign-in was cancelled. Return to Aglit to try again.'); return; }
    pending = (async () => {
      const result = await json(tokenEndpoint, { method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId,
          redirect_uri: redirectUri, code: code!, code_verifier: verifier }) });
      if (!token(result.access_token) || /^xai[-_]/i.test(result.access_token) || !token(result.refresh_token) ||
          result.token_type !== undefined && (typeof result.token_type !== 'string' || result.token_type.toLowerCase() !== 'bearer') ||
          result.expires_in !== undefined && (typeof result.expires_in !== 'number' || !Number.isSafeInteger(result.expires_in) ||
            result.expires_in <= 0 || result.expires_in > 31536000) ||
          result.id_token !== undefined && !token(result.id_token)) throw failure();
      const user = typeof result.id_token === 'string' ? await identity(result.id_token) : {};
      const now = Date.now();
      const auth = Buffer.from(JSON.stringify({ type: 'xai', auth_kind: 'oauth', access_token: result.access_token,
        refresh_token: result.refresh_token, token_type: 'Bearer', ...user,
        ...(typeof result.id_token === 'string' ? { id_token: result.id_token } : {}),
        ...(typeof result.expires_in === 'number' ? { expires_in: result.expires_in,
          expired: new Date(now + result.expires_in * 1000).toISOString() } : {}),
        last_refresh: new Date(now).toISOString(), base_url: 'https://api.x.ai/v1',
        redirect_uri: redirectUri, token_endpoint: tokenEndpoint }));
      try { await live(); await deps.persistCredential(auth); await live(); }
      finally { auth.fill(0); }
      status = 'connected'; send(200, 'Sign-in complete. You can return to Aglit.');
    })().catch(() => { status = 'failed'; send(400, 'Sign-in could not be completed. Return to Aglit to try again.'); });
  });
  server.requestTimeout = 15000; server.headersTimeout = 10000; server.keepAliveTimeout = 1000; server.maxHeadersCount = 32;
  server.maxConnections = 4;
  const deadline = setTimeout(() => { status = 'failed'; void close(); }, 10 * 60 * 1000);
  const close = () => closing ??= (async () => {
    active = false; lifetime.abort(); clearTimeout(deadline); deps.signal.removeEventListener('abort', abort);
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    await pending;
  })();
  const abort = () => { status = 'failed'; lifetime.abort(); if (!starting) void close(); };
  deps.signal.addEventListener('abort', abort, { once: true });
  try {
    await live();
    const discovery = await json(issuer + '/.well-known/openid-configuration');
    if (discovery.issuer !== issuer || discovery.authorization_endpoint !== authorizationEndpoint ||
        discovery.token_endpoint !== tokenEndpoint || discovery.jwks_uri !== jwksUri ||
        !Array.isArray(discovery.response_types_supported) || !discovery.response_types_supported.includes('code') ||
        !Array.isArray(discovery.code_challenge_methods_supported) || !discovery.code_challenge_methods_supported.includes('S256') ||
        !Array.isArray(discovery.id_token_signing_alg_values_supported) || !discovery.id_token_signing_alg_values_supported.includes('ES256')) throw failure();
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const address = server.address(); if (!address || typeof address === 'string') throw failure();
    redirectUri = `http://127.0.0.1:${address.port}/callback`;
    const url = new URL(authorizationEndpoint);
    url.search = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state, nonce,
      referrer: 'aglit' }).toString();
    await live(); starting = false;
    return { url: url.toString(), status: () => status, close,
      async completeCode(code:string){
        await live();if(submitted||! /^[A-Za-z0-9_-]{1,8192}$/.test(code))throw failure();
        const callback=new URL(redirectUri);callback.search=new URLSearchParams({state,code}).toString();
        const result=await fetch(callback,{redirect:'error',signal:AbortSignal.any([deps.signal,lifetime.signal,AbortSignal.timeout(30000)])});
        await result.body?.cancel();if(!result.ok||status!=='connected')throw failure();
      },
    };
  } catch { starting = false; await close(); throw failure(); }
}
