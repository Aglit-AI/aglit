import { execFile } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { promisify } from 'node:util';
import type { RuntimeApi } from '@aglit-ai/types';
import type { ModelDispatch } from '@aglit-ai/runtime-api/node/providers/model-connection-service';

/**
 * Full proxy for a shared Claude account (provider row `claude` in
 * runtime-api/provider/provider-sharing.cjs).
 *
 * A computer without its own Claude sign-in runs Claude Code against the loopback model
 * broker. The broker wraps each Anthropic Messages request in the existing Responses
 * envelope and sends it over the private encrypted device channel (`POST /models/responses`)
 * to the account host. The host attaches its own Claude credential, calls Anthropic and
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
/** Every message this module shows in a chat starts with this, so the chat can drop Claude Code's own prefix. */
export const CLAUDE_SHARED_MESSAGE_PREFIX = 'Shared Claude account: ';
/** Where the host owner saves the credential used for other computers (macOS login keychain). */
export const CLAUDE_SHARING_KEYCHAIN = { service: 'Aglit Claude Sharing', account: 'claude' } as const;
const SAVE_COMMAND = `security add-generic-password -U -s "${CLAUDE_SHARING_KEYCHAIN.service}" -a ${CLAUDE_SHARING_KEYCHAIN.account} -w`;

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
 * The host's credential for calls made on behalf of its owner's other computers.
 *
 * The host owner creates it with Claude Code's own `claude setup-token` (a long-lived,
 * inference-only token for a Claude subscription) or uses an Anthropic API key, and saves
 * it in the login keychain. Aglit does not read Claude Code's stored sign-in and never
 * renews or rotates anything. The value is held in memory for one minute at a time.
 */
let cached: { value: string | null; until: number } | undefined;
async function readSharingCredential(): Promise<string | null> {
  if (cached && cached.until > Date.now()) return cached.value;
  let value: string | null = null;
  if (process.platform === 'darwin') {
    try {
      const { stdout } = await execute('/usr/bin/security',
        ['find-generic-password', '-s', CLAUDE_SHARING_KEYCHAIN.service, '-a', CLAUDE_SHARING_KEYCHAIN.account, '-w'],
        { timeout: 5000, maxBuffer: 16384, windowsHide: true });
      const read = stdout.trim();
      if (/^sk-ant-[A-Za-z0-9_-]{20,4000}$/.test(read)) value = read;
    } catch { /* No saved credential, or the keychain is locked. */ }
  }
  cached = { value, until: Date.now() + (value ? 60_000 : 15_000) };
  return value;
}
/** Whether this computer can serve its Claude account to the owner's other computers. */
export async function claudeSharingConfigured(): Promise<boolean> {
  return (await readSharingCredential()) !== null;
}

let active = 0;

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
    `${hostName()} is not set up to share its Claude account. On ${hostName()}, run "claude setup-token" and save the token with: ${SAVE_COMMAND}`));
  if (active >= CLAUDE_SHARED_MAX_CONCURRENT) return done(errorResponse(429, 'rate_limit_error',
    `${hostName()} is already serving ${CLAUDE_SHARED_MAX_CONCURRENT} Claude requests for other computers.`));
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
  active += 1;
  let released = false;
  const free = () => { if (!released) { released = true; active -= 1; } };
  try {
    const response = await fetch(url, { method: 'POST', redirect: 'error', headers, body: JSON.stringify(input), signal });
    if (response.status === 401) {
      // The private device channel reads 401 as its own sign-in failure, and the saved
      // credential may have just been replaced: answer 403 and read the keychain again next time.
      await response.body?.cancel().catch(() => undefined);
      cached = undefined; free();
      return done(errorResponse(403, 'permission_error',
        `Anthropic rejected the Claude credential that ${hostName()} shares (expired or revoked). On ${hostName()}, run "claude setup-token" again and save the new token with: ${SAVE_COMMAND}`));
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
  const host = async () => { const label = await options.hostLabel().catch(() => undefined); return label ? `"${label}"` : 'the computer that shares it'; };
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
  let result: ModelDispatch;
  try {
    result = await options.dispatch({ connection_id: options.connectionId, model: options.model, input,
      stream: !options.countTokens && input.stream === true, metadata } as unknown as ModelResponseRequest);
    options.hold(result);
  } catch (error) {
    if (options.signal.aborted || res.destroyed) return;
    const message = error instanceof Error ? error.message : '';
    console.error('[ClaudeSharedProxy] Account host request failed', message.slice(0, 200));
    const signIn = (error as { status?: number } | null)?.status === 401 || /sign[- ]in (again|required)|session expired/i.test(message);
    const pairing = (error as { code?: string } | null)?.code === 'MODEL_AUTHENTICATION_REQUIRED' || /unauthorized|authentication denied/i.test(message);
    await send(errorResponse(403, 'permission_error',
      signIn ? 'your Aglit sign-in on this computer has expired. Sign in again to use shared model accounts.'
      : pairing ? `${await host()} no longer accepts this computer. Connect the two computers again in Aglit, or choose another model account for this chat.`
      : `${await host()} did not answer. Check that Aglit is open and online on that computer, or choose another model account for this chat.`));
    return;
  }
  const response = result.response;
  if (!response.ok) {
    // Anthropic's own errors (rate limit, overload, invalid request) pass through unchanged so
    // Claude Code handles them as usual. Anything else came from the relay or the host itself.
    const text = Buffer.from(await response.arrayBuffer().catch(() => new ArrayBuffer(0))).subarray(0, 65536).toString('utf8');
    let parsed: unknown; try { parsed = JSON.parse(text); } catch { parsed = undefined; }
    if (isAnthropicError(parsed)) {
      const error = (parsed as { error: { message: string } }).error;
      const named = error.message.includes(HOST);
      if (named) error.message = error.message.split(HOST).join(await host());
      await send(new Response(named ? JSON.stringify(parsed) : text, { status: response.status, headers: { 'content-type': 'application/json' } })); return;
    }
    console.error('[ClaudeSharedProxy] Account host answered', response.status);
    await send(errorResponse(403, 'permission_error',
      `${await host()} could not serve this request (HTTP ${response.status}). Check that Aglit is open and online on that computer and that it still shares its Claude account, or choose another model account for this chat.`));
    return;
  }
  await send(response);
}
