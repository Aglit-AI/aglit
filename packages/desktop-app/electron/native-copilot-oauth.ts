/** The public OAuth client and read:user scope used by pinned LiteLLM 1.106.6's
 * GitHub Copilot authenticator. The SDK never performs interactive login or
 * reads token files: the original native owner holds all credential custody. */
export const COPILOT_DEVICE_CLIENT_ID = 'Iv1.b507a08c87ecfe98';
const credentialKind = 'aglit-copilot-oauth-credential-v1';
const unavailable = () => Error('Copilot sign-in unavailable');
class TemporaryOAuthTransportError extends Error {
  constructor(readonly retryAfterMs = 0) { super('Copilot sign-in temporarily unavailable'); }
}
const tokenValid = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 65536 && !/[\x00-\x20\x7f]/.test(v);
const loginValid = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(v);
type Identity = { login: string; githubUserId: string };
type Credential = Identity & { kind: typeof credentialKind; ownerId: string; host: 'https://github.com'; accessToken: string };

/** Projection only; native caller authorization remains mandatory on every read. */
export function parseCopilotOAuthCredential(bytes: Buffer, ownerId: string): Readonly<Credential> {
  try {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 70000) throw unavailable();
  const v = JSON.parse(bytes.toString('utf8'));
  if (!v || typeof v !== 'object' || Array.isArray(v) ||
      Object.keys(v).sort().join(',') !== 'accessToken,githubUserId,host,kind,login,ownerId' ||
      v.kind !== credentialKind || v.ownerId !== ownerId || v.host !== 'https://github.com' ||
      !loginValid(v.login) || typeof v.githubUserId !== 'string' || !/^[1-9]\d{0,15}$/.test(v.githubUserId) || !tokenValid(v.accessToken)) throw unavailable();
  return Object.freeze(v);
  } catch { throw unavailable(); }
}

async function json(response: Response): Promise<Record<string, unknown>> {
  if (!response.ok || !response.body) { await response.body?.cancel(); throw unavailable(); }
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) { const next = await reader.read(); if (next.done) break;
      size += next.value.byteLength; if (size > 70000) throw unavailable(); chunks.push(next.value); }
    const bytes = Buffer.concat(chunks);
    let value; try { value = JSON.parse(bytes.toString('utf8')); } catch { throw unavailable(); } finally { bytes.fill(0); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw unavailable();
    return value;
  } finally { for (const chunk of chunks) chunk.fill(0); await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}

function sleep(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const abort = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(unavailable()); };
    if (signal.aborted) { reject(unavailable()); return; }
    timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, milliseconds);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

/** Explicit foreground sign-in only. Passive model discovery must not call this.
 * Native composition persists to its existing protected store; this module has
 * no filesystem, OS Keychain, browser-cookie or environment credential access. */
export async function beginNativeCopilotDeviceLogin(deps: {
  ownerId: string; expectedLogin?: string; signal: AbortSignal;
  assertOwner(): Promise<unknown>;
  persistCredential(bytes: Buffer): Promise<void>;
}) {
  if (!tokenValid(deps.ownerId) || deps.ownerId.length > 512 || deps.expectedLogin !== undefined && !loginValid(deps.expectedLogin) || deps.signal.aborted) throw unavailable();
  const ownerId = deps.ownerId, expectedLogin = deps.expectedLogin;
  let deviceCode: string | undefined, pending: Promise<Identity> | undefined, completed: Identity | undefined;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  const lifetime = new AbortController(), cancel = () => { deviceCode = undefined; clearTimeout(expiryTimer);
    lifetime.abort(); deps.signal.removeEventListener('abort', cancel); };
  deps.signal.addEventListener('abort', cancel, { once: true }); if (deps.signal.aborted) cancel();
  const live = async () => { deps.signal.throwIfAborted(); lifetime.signal.throwIfAborted(); await deps.assertOwner(); deps.signal.throwIfAborted(); lifetime.signal.throwIfAborted(); };
  const send = async (url: string, init: RequestInit) => {
    await live();
    let response: Response;
    try { response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(15000)]) }); }
    catch { await live(); throw new TemporaryOAuthTransportError(); }
    if (response.status === 429 || response.status >= 500) {
      const header = response.headers.get('retry-after');
      const delay = header && header.length <= 128 ? /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now() : 0;
      await response.body?.cancel(); await live();
      throw new TemporaryOAuthTransportError(Number.isFinite(delay) && delay > 0 ? Math.min(delay, 1800000) : 0);
    }
    const data = await json(response); await live(); return data;
  };
  const request = (url: string, body: Record<string, string>) => send(url, { method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'GitHubCopilotChat/0.26.7' }, body: JSON.stringify(body) });
  const githubIdentity = async (accessToken: string) => {
    for (let attempt = 0; ; attempt++) {
      try { return await send('https://api.github.com/user', { headers: { authorization: 'Bearer ' + accessToken,
        accept: 'application/vnd.github+json', 'user-agent': 'GitHubCopilotChat/0.26.7' } }); }
      catch (error) { if (!(error instanceof TemporaryOAuthTransportError) || attempt >= 2) throw error;
        await sleep(Math.max((attempt + 1) * 5000, error.retryAfterMs), lifetime.signal); }
    }
  };
  try {
    const data = await request('https://github.com/login/device/code', { client_id: COPILOT_DEVICE_CLIENT_ID, scope: 'read:user' });
    if (!tokenValid(data.device_code) || data.device_code.length > 4096 || typeof data.user_code !== 'string' || !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(data.user_code) ||
        data.verification_uri !== 'https://github.com/login/device' || typeof data.expires_in !== 'number' || !Number.isSafeInteger(data.expires_in) || data.expires_in < 1 || data.expires_in > 1800 ||
        data.interval !== undefined && (typeof data.interval !== 'number' || !Number.isSafeInteger(data.interval) || data.interval < 1 || data.interval > 60)) throw unavailable();
    deviceCode = data.device_code;
    const expiresAt = Date.now() + data.expires_in * 1000;
    expiryTimer = setTimeout(cancel, data.expires_in * 1000); expiryTimer.unref();
    let interval = (data.interval as number | undefined ?? 5) * 1000;
    return Object.freeze({ userCode: data.user_code, verificationUri: data.verification_uri, expiresAt, cancel,
      complete(): Promise<Identity> {
        if (completed) return live().then(() => ({ ...completed! }));
        return pending ??= (async () => {
          try {
            while (Date.now() < expiresAt) {
              await sleep(Math.min(interval, Math.max(0, expiresAt - Date.now())), lifetime.signal); await live();
              if (Date.now() >= expiresAt || !deviceCode) throw unavailable();
              let data: Record<string, unknown>;
              try { data = await request('https://github.com/login/oauth/access_token', { client_id: COPILOT_DEVICE_CLIENT_ID,
                device_code: deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }); }
              catch (error) { if (!(error instanceof TemporaryOAuthTransportError)) throw error;
                interval = Math.max(Math.min(60000, interval + 5000), error.retryAfterMs); continue; }
              if (data.error === 'authorization_pending') continue;
              if (data.error === 'slow_down') { interval = Math.min(60000, interval + 5000); continue; }
              if (data.error || !tokenValid(data.access_token) || data.token_type !== 'bearer') throw unavailable();
              const user = await githubIdentity(data.access_token); await live();
              if (!loginValid(user.login) || typeof user.id !== 'number' || !Number.isSafeInteger(user.id) || user.id < 1 ||
                  expectedLogin !== undefined && user.login !== expectedLogin) throw unavailable();
              const identity = { login: user.login, githubUserId: String(user.id) };
              const bytes = Buffer.from(JSON.stringify({ ...identity, kind: credentialKind, ownerId, host: 'https://github.com', accessToken: data.access_token }));
              try { parseCopilotOAuthCredential(bytes, ownerId); await live(); await deps.persistCredential(bytes); await live(); }
              finally { bytes.fill(0); }
              completed = Object.freeze(identity); return { ...identity };
            }
            throw unavailable();
          } finally { deviceCode = undefined; clearTimeout(expiryTimer); deps.signal.removeEventListener('abort', cancel); }
        })();
      },
    });
  } catch { deviceCode = undefined; cancel(); deps.signal.removeEventListener('abort', cancel); throw unavailable(); }
}
