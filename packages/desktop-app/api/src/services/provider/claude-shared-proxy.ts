import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { promisify } from 'node:util';
import type { RuntimeApi } from '@aglit-ai/types';
import type { ModelDispatch } from '@aglit-ai/runtime-api/node/providers/model-connection-service';
import { PathManager } from '../../utils/path-manager';
import { claudeCodeEnvironment, resolveClaudeCodeCli } from './claude-code-invocation';

/**
 * Full proxy for a shared Claude account (provider row `claude` in
 * runtime-api/provider/provider-sharing.cjs).
 *
 * A computer without its own Claude sign-in runs Claude Code against the loopback model
 * broker, for an account another computer shares directly or through an account pool. The broker wraps each Anthropic Messages request in the existing Responses
 * envelope and sends it over the private encrypted device channel (`POST /models/responses`)
 * to the account host. The host attaches its own Claude Code sign-in, calls Anthropic and
 * streams the reply back. The credential never leaves the host: it is not sent to, logged
 * on or stored on the requesting computer.
 *
 * Contract: docs/model-proxy-inference-routing.md, "Claude (full proxy)".
 */
type ModelResponseRequest = RuntimeApi.ModelResponseRequest;
const execute = promisify(execFile);

export const CLAUDE_SHARED_PROTOCOL = 'anthropic-messages';
/** Largest Anthropic request body forwarded; Claude Code reports 413 as "Request too large (max 32MB)". */
export const CLAUDE_SHARED_MAX_REQUEST_BYTES = 32 * 1024 * 1024;
/** Upstream calls the host runs at once for other computers. Further requests get 429 and Claude Code retries. */
export const CLAUDE_SHARED_MAX_CONCURRENT = 8;
/** How long a request waits for a busy host before it is refused with 429. */
const CLAUDE_SHARED_SLOT_WAIT_MS = 30_000;
/** Waits before the second and third try when the account host cannot be reached for a moment. */
const RETRY_DELAYS_MS = [1500, 4000];
/** Every message this module shows in a chat starts with this, so the chat can drop Claude Code's own prefix. */
export const CLAUDE_SHARED_MESSAGE_PREFIX = 'Shared Claude account: ';
export const CLAUDE_POOL_UNAVAILABLE = 'The account pool is unavailable for this model right now.';
const ANTHROPIC_ORIGIN = 'https://api.anthropic.com';
const OAUTH_BETA = 'oauth-2025-04-20';
const header = (value: unknown, limit = 1024): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= limit && /^[\x20-\x7e]+$/.test(value);
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
/** Stands for the account host in a sentence the host writes. The requesting computer puts in
 * the name it shows for that computer; the host's own network name means nothing to a person there. */
const HOST = '{{account-host}}';
const hostName = () => HOST;

function errorResponse(status: number, type: string, message: string): Response {
  return new Response(JSON.stringify({ type: 'error', error: { type, message: CLAUDE_SHARED_MESSAGE_PREFIX + message } }),
    { status, headers: { 'content-type': 'application/json' } });
}
const isAnthropicError = (value: unknown) =>
  record(value) && value.type === 'error' && record(value.error) && typeof value.error.message === 'string';

/** Removes Claude Code's own prefix from a failure this module wrote, leaving the plain sentence. */
export function sharedClaudeFailureText(failure: string): string {
  const at = failure.indexOf(CLAUDE_SHARED_MESSAGE_PREFIX);
  return at > 0 && /^(?:Failed to authenticate\. )?API Error: \d{3} $/.test(failure.slice(0, at)) ? failure.slice(at) : failure;
}

// ---------------------------------------------------------------------------
// Account host
// ---------------------------------------------------------------------------

/**
 * The host's own Claude Code sign-in, found where Claude Code keeps it on this computer:
 * the macOS login keychain item `Claude Code-credentials` (with Claude Code's suffix for a
 * non-default Claude home), or `.credentials.json` in the Claude home on every platform.
 *
 * Only the current access token is used, and only for the upstream call. Aglit never uses
 * the refresh token and never writes either store: renewal stays with Claude Code. When the
 * token is about to expire, Claude Code on this computer is asked for its status once, which
 * lets it renew its own sign-in, and the stores are read again. The token is held in memory
 * for at most one minute and never leaves this computer.
 */
type StoredLogin = { token: string; expiresAt: number };
const EXPIRY_MARGIN_MS = 2 * 60_000;
function parseStoredLogin(raw: string): StoredLogin | null {
  try {
    const oauth = (JSON.parse(raw) as { claudeAiOauth?: { accessToken?: unknown; expiresAt?: unknown } }).claudeAiOauth;
    if (typeof oauth?.accessToken !== 'string' || !/^sk-ant-[A-Za-z0-9_-]{20,4000}$/.test(oauth.accessToken)) return null;
    return { token: oauth.accessToken, expiresAt: typeof oauth.expiresAt === 'number' ? oauth.expiresAt : Infinity };
  } catch { return null; }
}
async function readStoredLogins(): Promise<StoredLogin[]> {
  const home = PathManager.getProviderHomes().claude;
  const configDir = home.source === 'user' ? path.join(os.homedir(), '.claude') : home.configDir;
  const found: StoredLogin[] = [];
  if (process.platform === 'darwin') {
    const service = 'Claude Code-credentials' +
      (home.source === 'user' ? '' : '-' + createHash('sha256').update(configDir).digest('hex').slice(0, 8));
    try {
      const { stdout } = await execute('/usr/bin/security', ['find-generic-password', '-s', service, '-w'],
        { timeout: 5000, maxBuffer: 65536, windowsHide: true });
      const login = parseStoredLogin(stdout.trim());
      if (login) found.push(login);
    } catch { /* No keychain item, or the keychain is locked. */ }
  }
  try {
    const login = parseStoredLogin(await readFile(path.join(configDir, '.credentials.json'), 'utf8'));
    if (login) found.push(login);
  } catch { /* No credentials file. */ }
  return found;
}
let cached: { value: string | null; until: number } | undefined;
let renewing: Promise<void> | undefined;
async function readSharingCredential(): Promise<string | null> {
  if (cached && cached.until > Date.now()) return cached.value;
  const current = async () => (await readStoredLogins())
    .filter(login => login.expiresAt - EXPIRY_MARGIN_MS > Date.now())
    .sort((a, b) => b.expiresAt - a.expiresAt)[0];
  let login = await current();
  if (!login) {
    // Claude Code renews its own sign-in when it runs; ask it once, then look again.
    renewing ??= (async () => {
      const { cli } = await resolveClaudeCodeCli();
      if (cli) await execute(cli.command, [...cli.prefixArgs, 'auth', 'status'],
        { timeout: 20000, maxBuffer: 65536, windowsHide: true, env: claudeCodeEnvironment() }).catch(() => undefined);
    })().finally(() => { renewing = undefined; });
    await renewing;
    login = await current();
  }
  const value = login?.token ?? null;
  cached = { value, until: value ? Math.min(Date.now() + 60_000, login!.expiresAt - EXPIRY_MARGIN_MS) : Date.now() + 15_000 };
  return value;
}
/** Whether this computer can serve its Claude account to the owner's other computers. */
export async function claudeSharingConfigured(): Promise<boolean> {
  return (await readSharingCredential()) !== null;
}

let active = 0;
/** Requests waiting for one of the host's upstream slots, oldest first. */
const slotWaiters: Array<() => void> = [];
/**
 * Takes an upstream slot, waiting up to CLAUDE_SHARED_SLOT_WAIT_MS for one when all are
 * busy. A phone does not retry a refusal the way Claude Code does, so a short wait here
 * is the difference between a reply and a failed turn. False: none came free in time.
 */
function takeSlot(signal: AbortSignal): Promise<boolean> {
  if (active < CLAUDE_SHARED_MAX_CONCURRENT) { active += 1; return Promise.resolve(true); }
  if (signal.aborted) return Promise.resolve(false);
  return new Promise(resolve => {
    const settle = (granted: boolean) => {
      clearTimeout(timer); signal.removeEventListener('abort', giveUp);
      const index = slotWaiters.indexOf(grant);
      if (index >= 0) slotWaiters.splice(index, 1);
      resolve(granted);
    };
    // The releasing request hands its slot over, so `active` stays counted.
    const grant = () => settle(true);
    const giveUp = () => settle(false);
    const timer = setTimeout(giveUp, CLAUDE_SHARED_SLOT_WAIT_MS);
    signal.addEventListener('abort', giveUp, { once: true });
    slotWaiters.push(grant);
  });
}
function freeSlot(): void {
  const next = slotWaiters[0];
  if (next) next(); else active -= 1;
}

/**
 * Serves one wrapped Anthropic request on the account host. The caller (the model
 * connection service behind `POST /models/responses`) has already enforced the owner,
 * the enrolled device and the publication of this account, and re-checks them every
 * second while the response streams; `signal` aborts when the requester goes away.
 */
export async function dispatchSharedClaudeRequest(body: ModelResponseRequest, signal: AbortSignal): Promise<ModelDispatch> {
  const metadata: Record<string, unknown> = record(body.metadata) ? body.metadata : {};
  if (metadata.aglit_protocol !== CLAUDE_SHARED_PROTOCOL)
    throw Error('Claude models run through Claude Code, not through the model broker');
  const input = body.input as unknown;
  const done = (response: Response): ModelDispatch =>
    ({ response, release: async () => { await response.body?.cancel().catch(() => undefined); } });
  const countTokens = metadata.path === 'count_tokens';
  if (!record(input) || typeof input.model !== 'string' || !/^claude-[A-Za-z0-9._-]{1,100}$/.test(input.model) ||
      !Array.isArray(input.messages) || metadata.path !== 'messages' && !countTokens ||
      !header(metadata.anthropic_version, 32) || !/^\d{4}-\d{2}-\d{2}$/.test(metadata.anthropic_version) ||
      metadata.anthropic_beta !== undefined && !header(metadata.anthropic_beta, 2048) ||
      metadata.user_agent !== undefined && !header(metadata.user_agent, 256) ||
      metadata.x_app !== undefined && !header(metadata.x_app, 64))
    return done(errorResponse(400, 'invalid_request_error', 'the request from the other computer is not a valid Claude Code request.'));
  const credential = await readSharingCredential();
  if (!credential) return done(errorResponse(403, 'permission_error',
    `${hostName()} has no current Claude Code sign-in to share. On ${hostName()}, open Claude Code and sign in again (run "claude", then /login).`));
  const waitStarted = Date.now();
  if (!await takeSlot(signal)) {
    if (signal.aborted) throw Error('Shared Claude request cancelled while waiting for a slot');
    console.warn('[ClaudeSharedProxy] Refused a request: every upstream slot stayed busy', {
      status: 429, active, waiting: slotWaiters.length, waitedMs: Date.now() - waitStarted, model: input.model, path: metadata.path });
    return done(errorResponse(429, 'rate_limit_error',
      `${hostName()} is already serving ${CLAUDE_SHARED_MAX_CONCURRENT} Claude requests for other computers.`));
  }
  const oauth = credential.startsWith('sk-ant-oat');
  const betas = new Set(typeof metadata.anthropic_beta === 'string'
    ? metadata.anthropic_beta.split(',').map((value: string) => value.trim()).filter(Boolean) : []);
  if (oauth) betas.add(OAUTH_BETA);
  const stream = !countTokens && input.stream === true;
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: stream ? 'text/event-stream' : 'application/json',
    'anthropic-version': metadata.anthropic_version as string,
    ...(betas.size ? { 'anthropic-beta': [...betas].join(',') } : {}),
    ...(typeof metadata.user_agent === 'string' ? { 'user-agent': metadata.user_agent } : {}),
    ...(typeof metadata.x_app === 'string' ? { 'x-app': metadata.x_app } : {}),
    ...(oauth ? { authorization: 'Bearer ' + credential } : { 'x-api-key': credential }),
  };
  const url = ANTHROPIC_ORIGIN + (countTokens ? '/v1/messages/count_tokens' : '/v1/messages') + (metadata.beta_query === true ? '?beta=true' : '');
  let released = false;
  const free = () => { if (!released) { released = true; freeSlot(); } };
  try {
    const response = await fetch(url, { method: 'POST', redirect: 'error', headers, body: JSON.stringify(input), signal });
    if (response.status === 401) {
      // The private device channel reads 401 as its own sign-in failure, and Claude Code may
      // have just renewed its sign-in: answer 403 and read the stores again next time.
      await response.body?.cancel().catch(() => undefined);
      cached = undefined; free();
      return done(errorResponse(403, 'permission_error',
        `Anthropic rejected the Claude Code sign-in on ${hostName()} (expired or revoked). On ${hostName()}, open Claude Code and sign in again (run "claude", then /login).`));
    }
    return { response, release: async () => { try { await response.body?.cancel().catch(() => undefined); } finally { free(); } } };
  } catch (error) {
    free();
    if (signal.aborted) throw error;
    // Only the fixed category: never the request, the credential or Anthropic's raw error.
    console.error('[ClaudeSharedProxy] Anthropic request failed', error instanceof Error ? error.name : 'Unknown error');
    return done(errorResponse(502, 'api_error', `${hostName()} could not reach Anthropic.`));
  }
}

// ---------------------------------------------------------------------------
// Requesting computer
// ---------------------------------------------------------------------------

/** The loopback path Claude Code is pointed at: `<broker>/connections/<id>/anthropic/<chat model>`. */
export const sharedClaudeRoute = (pathname: string) => {
  const match = /^\/connections\/([^/]+)\/anthropic\/([^/]+)\/v1\/messages(\/count_tokens)?$/.exec(pathname);
  if (!match) return null;
  try {
    const connectionId = decodeURIComponent(match[1]), model = decodeURIComponent(match[2]);
    if (!/^[A-Za-z0-9._:-]{1,200}$/.test(connectionId) || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(model)) return null;
    return { connectionId, model, countTokens: Boolean(match[3]) };
  } catch { return null; }
};
export function sharedClaudeBaseUrl(brokerBaseUrl: string, connectionId: string, model: string): string {
  return new URL(`/connections/${encodeURIComponent(connectionId)}/anthropic/${encodeURIComponent(model)}`, brokerBaseUrl).href;
}

/**
 * Forwards one Claude Code request from the loopback broker to the account host and
 * relays the reply. Every failure is answered in Anthropic's error shape with a sentence
 * a person can act on. 403 is used for failures that a retry cannot fix: Claude Code
 * shows it once, while it retries 429 and 5xx on its own.
 */
export async function forwardSharedClaudeRequest(req: IncomingMessage, res: ServerResponse, options: {
  connectionId: string; model: string; countTokens: boolean; betaQuery: boolean; signal: AbortSignal;
  dispatch(body: ModelResponseRequest): Promise<ModelDispatch>;
  /** The broker releases the dispatch when the request ends. */
  hold(result: ModelDispatch): void;
  /** Display name of the computer that shares the account, when it is known. */
  hostLabel(): Promise<string | undefined>;
  /** The connection is an account pool: any member computer with a Claude sign-in may serve it. */
  pool?: boolean;
}): Promise<void> {
  const send = async (response: Response) => {
    res.writeHead(response.status, { 'content-type': response.headers.get('content-type') ?? 'application/json' });
    if (response.body) for await (const bytes of response.body as unknown as AsyncIterable<Uint8Array>) {
      if (!res.write(bytes)) await new Promise<void>((resolve, reject) => {
        const finish = () => { res.off('drain', drain); res.off('close', close); };
        const drain = () => { finish(); resolve(); }, close = () => { finish(); reject(Error('Closed')); };
        res.once('drain', drain); res.once('close', close);
      });
    }
    res.end();
  };
  const host = async () => { if (options.pool) return 'The account pool'; const label = await options.hostLabel().catch(() => undefined); return label ? `"${label}"` : 'The computer that shares it'; };
  const check = options.pool ? 'Check that a computer in the pool with a Claude sign-in has Aglit open and is online'
    : 'Check that Aglit is open and online on that computer';
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += (chunk as Buffer).byteLength;
    if (size > CLAUDE_SHARED_MAX_REQUEST_BYTES) { await send(errorResponse(413, 'request_too_large', 'the request is larger than 32 MB.')); return; }
    chunks.push(chunk as Buffer);
  }
  let input: unknown;
  try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { input = undefined; }
  if (!record(input)) { await send(errorResponse(400, 'invalid_request_error', 'Claude Code sent a request that is not JSON.')); return; }
  const one = (name: string) => { const value = req.headers[name]; return typeof value === 'string' ? value : undefined; };
  const metadata: Record<string, unknown> = {
    aglit_protocol: CLAUDE_SHARED_PROTOCOL, path: options.countTokens ? 'count_tokens' : 'messages', beta_query: options.betaQuery,
    anthropic_version: one('anthropic-version') ?? '2023-06-01',
    ...(one('anthropic-beta') ? { anthropic_beta: one('anthropic-beta') } : {}),
    ...(one('user-agent') ? { user_agent: one('user-agent') } : {}),
    ...(one('x-app') ? { x_app: one('x-app') } : {}),
  };
  // One Claude Code conversation stays on one pool account, which keeps its prompt cache.
  const session = one('x-claude-code-session-id');
  const request = { connection_id: options.connectionId, model: options.model, input,
    stream: !options.countTokens && input.stream === true, metadata,
    ...(session && /^[A-Za-z0-9._:-]{1,128}$/.test(session) ? { prompt_cache_key: 'claude-code:' + session } : {}),
  } as unknown as ModelResponseRequest;
  // A host or relay that has just restarted answers 502, 503 or 504 (or drops the request)
  // for a few seconds without reaching Anthropic. Try again briefly before failing the turn.
  for (let attempt = 0; ; attempt += 1) {
    const last = attempt >= RETRY_DELAYS_MS.length;
    const again = async () => {
      await new Promise(resolve => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
      return !options.signal.aborted && !res.destroyed;
    };
    let result: ModelDispatch;
    try {
      result = await options.dispatch(request);
    } catch (error) {
      if (options.signal.aborted || res.destroyed) return;
      const message = error instanceof Error ? error.message : '';
      console.error('[ClaudeSharedProxy] Account host request failed', message.slice(0, 200));
      const signIn = (error as { status?: number } | null)?.status === 401 || /sign[- ]in (again|required)|session expired/i.test(message);
      const pairing = (error as { code?: string } | null)?.code === 'MODEL_AUTHENTICATION_REQUIRED' || /unauthorized|authentication denied/i.test(message);
      // Routing found no available connection. A fast transport retry
      // would just repeat discovery and misreport a missing route as an offline host.
      if (options.pool && !signIn && !pairing &&
          (error as { code?: string } | null)?.code === 'MODEL_CONNECTION_UNAVAILABLE') {
        await send(errorResponse(403, 'permission_error', CLAUDE_POOL_UNAVAILABLE));
        return;
      }
      if (!signIn && !pairing && !last) { if (await again()) continue; return; }
      await send(errorResponse(403, 'permission_error',
        signIn ? 'your Aglit sign-in on this computer has expired. Sign in again to use shared model accounts.'
        : pairing ? `${await host()} no longer accepts this computer. Connect the two computers again in Aglit, or choose another model account for this chat.`
        : `${await host()} did not answer. ${check}, or choose another model account for this chat.`));
      return;
    }
    const response = result.response;
    if (response.ok) { options.hold(result); await send(response); return; }
    // Anthropic's own errors (rate limit, overload, invalid request) pass through unchanged so
    // Claude Code handles them as usual. Anything else came from the relay or the host itself.
    const text = Buffer.from(await response.arrayBuffer().catch(() => new ArrayBuffer(0))).subarray(0, 65536).toString('utf8');
    await result.release().catch(() => undefined);
    let parsed: unknown; try { parsed = JSON.parse(text); } catch { parsed = undefined; }
    if (isAnthropicError(parsed)) {
      const error = (parsed as { error: { message: string } }).error;
      const named = error.message.includes(HOST);
      if (named) error.message = error.message.split(HOST).join(await host());
      await send(new Response(named ? JSON.stringify(parsed) : text, { status: response.status, headers: { 'content-type': 'application/json' } })); return;
    }
    console.error('[ClaudeSharedProxy] Account host answered', response.status);
    if ([502, 503, 504].includes(response.status) && !last) { if (await again()) continue; return; }
    await send(errorResponse(403, 'permission_error',
      `${await host()} could not serve this request (HTTP ${response.status}). ${check}, or choose another model account for this chat.`));
    return;
  }
}
