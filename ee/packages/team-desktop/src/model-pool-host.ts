// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import type { Request, Response } from 'express';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { container } from 'tsyringe';
import { getLocalSessionDeviceId, loadCodexModelCatalog } from '../../../../packages/desktop-app/api/src/edition/host';
import { FileStorageManager } from '../../../../packages/desktop-app/api/src/services/core/file-storage-manager';
import { RemoteRequestReplayGuard } from '../../../../packages/desktop-app/api/src/services/remote/remote-request-replay-guard';
import { verifyWorkerIdentitySignature } from '../../../../packages/desktop-app/api/src/utils/remote-worker-identity';

/**
 * Aglit Account Pool host. The account server derives the requesting computer's team from
 * its device key, checks the team's operator grant, and forwards one Worker-signed team-v1
 * dispatch here (team-v2 when the grant attributes usage to the computer's verified owner email). This computer runs it through its own model connection (for example its
 * synced team account pool). Provider credentials never leave this computer; the requester
 * receives only the response.
 *
 * Two independent opt-ins are required: the operator grant naming this computer as the pool
 * device, and this computer's owner listing the team in `model-pool-hosting.json`.
 */
export const TEAM_MODEL_POOL_ROUTE = '/remote-access/api/models/team-pool/responses';
export const TEAM_MODEL_POOL_CATALOG_ROUTE = '/remote-access/api/models/team-pool/catalog';
const HANDLED = Symbol('aglit-team-model-pool');
const MAX_SKEW_MS = 5 * 60 * 1000;
const WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 32 * 1024 * 1024;
type Hosting = { version: 1; teams: { teamId: string; connectionId: string }[] };

const header = (req: Request, name: string): string | undefined => {
  const value = req.headers[name];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
};

const deny = (res: Response, status: number, code: string, message: string): true => {
  if (!res.headersSent) res.status(status).json({ error: { type: 'aglit_model_proxy_error', code, message, fallback_allowed: false } });
  else res.destroy();
  return true;
};

async function readHosting(userDataPath: string): Promise<Hosting | null> {
  try {
    const value = JSON.parse(await readFile(path.join(userDataPath, 'model-pool-hosting.json'), 'utf8')) as Hosting;
    if (value?.version !== 1 || !Array.isArray(value.teams) || value.teams.some(team =>
      typeof team?.teamId !== 'string' || !team.teamId || typeof team.connectionId !== 'string' ||
      !/^[A-Za-z0-9._:-]{1,200}$/.test(team.connectionId))) return null;
    return value;
  } catch {
    return null;
  }
}

/**
 * Device-owned rolling 24-hour token usage per team: `[at, tokens]`, or `[at, tokens, email]`
 * when the dispatch was signed with the requesting computer's verified owner email (team-v2).
 */
type UsageEntry = [number, number] | [number, number, string];
const usageFile = (userDataPath: string) => path.join(userDataPath, 'model-pool-hosting-usage.json');
async function readUsage(userDataPath: string): Promise<Record<string, UsageEntry[]>> {
  try {
    const value = JSON.parse(await readFile(usageFile(userDataPath), 'utf8')) as Record<string, UsageEntry[]>;
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}
/** Return when enough recorded usage will expire for this quota to admit work again. */
function quotaRetryAt(entries: UsageEntry[], limit: number, now: number, email?: string): number | null {
  const active = entries.filter(entry => entry[0] > now - WINDOW_MS && (email === undefined || entry[2] === email));
  let total = active.reduce((sum, entry) => sum + entry[1], 0);
  if (total < limit) return null;
  active.sort(([left], [right]) => left - right);
  for (const [at, tokens] of active) {
    total -= tokens;
    if (total < limit) return at + WINDOW_MS;
  }
  return null;
}
let usageWrite: Promise<void> = Promise.resolve();
const recordUsage = (userDataPath: string, teamId: string, tokens: number, email?: string) => {
  if (!Number.isFinite(tokens) || tokens <= 0) return usageWrite;
  usageWrite = usageWrite.then(async () => {
    const now = Date.now(), usage = await readUsage(userDataPath);
    for (const id of Object.keys(usage)) usage[id] = usage[id].filter(([at]) => at > now - WINDOW_MS).slice(-20_000);
    (usage[teamId] ??= []).push(email ? [now, Math.round(tokens), email] : [now, Math.round(tokens)]);
    const file = usageFile(userDataPath), temporary = `${file}.${process.pid}.tmp`;
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(temporary, JSON.stringify(usage), { mode: 0o600 });
    await rename(temporary, file);
  }).catch(error => console.warn('[TeamModelPool] Usage could not be saved', error instanceof Error ? error.message : error));
  return usageWrite;
};

/**
 * Reads the provider's final token usage from a Responses stream (`response.completed`) or JSON body.
 * Only top-level `usage` objects count: nested detail fields also carry `total_tokens`.
 */
class UsageMeter {
  private readonly decoder = new TextDecoder();
  private pending = '';
  private body = '';
  private total = 0;
  private messageInputTokens = 0;
  /** `wholeBody` keeps a non-streaming JSON body (bounded) so its top-level usage can be read. */
  constructor(private readonly wholeBody: boolean) {}
  push(bytes: Uint8Array) { this.feed(this.decoder.decode(bytes, { stream: true })); }
  finish(): number {
    this.feed(`${this.decoder.decode()}\n`);
    if (!this.total && this.body) this.read(this.body);
    return this.total;
  }
  private feed(text: string) {
    if (this.wholeBody) this.body = this.body.length + text.length <= MAX_BODY_BYTES ? this.body + text : '';
    const lines = `${this.pending}${text}`.split('\n');
    this.pending = lines.pop() ?? '';
    if (this.pending.length > MAX_BODY_BYTES) this.pending = '';
    for (const line of lines) if (line.startsWith('data:') && line.includes('"usage"')) this.read(line.slice(5));
  }
  private read(json: string) {
    try {
      const value = JSON.parse(json) as { type?: string; usage?: unknown; response?: { usage?: unknown }; message?: { usage?: unknown } };
      const usage = (value?.type === 'message_start' ? value.message?.usage : value?.response?.usage ?? value?.usage) as Record<string, unknown> | null | undefined;
      const count = (key: string) => typeof usage?.[key] === 'number' && Number.isSafeInteger(usage[key]) && (usage[key] as number) > 0 ? usage[key] as number : 0;
      const inputTokens = count('input_tokens') + count('cache_creation_input_tokens') + count('cache_read_input_tokens');
      if (value.type === 'message_start') this.messageInputTokens = inputTokens;
      this.total = Math.max(this.total, count('total_tokens') || Math.max(inputTokens, this.messageInputTokens) + count('output_tokens'));
    } catch { /* not a JSON event */ }
  }
}

/** Handles the team pool route completely; returns false for every other request. */
export async function serveTeamModelPoolDispatch(req: Request, res: Response): Promise<boolean> {
  const url = req.originalUrl || req.url;
  const route = url.split('?')[0];
  if (route !== TEAM_MODEL_POOL_ROUTE && route !== TEAM_MODEL_POOL_CATALOG_ROUTE) return false;
  const catalogRequest = route === TEAM_MODEL_POOL_CATALOG_ROUTE;
  if ((req as unknown as Record<symbol, boolean>)[HANDLED]) return true;
  (req as unknown as Record<symbol, boolean>)[HANDLED] = true;
  if (req.method !== 'POST' || url !== route) return deny(res, 404, 'team_pool_route_unavailable', 'Unsupported team pool request.');

  const storage = container.resolve(FileStorageManager);
  const raw = (req as Request & { rawBody?: Buffer }).rawBody;
  const timestamp = header(req, 'x-aglit-request-timestamp'), nonce = header(req, 'x-aglit-request-nonce');
  const workerId = header(req, 'x-aglit-worker-id'), signature = header(req, 'x-aglit-request-signature');
  const teamId = header(req, 'x-aglit-team-id'), teamDeviceId = header(req, 'x-aglit-team-device-id');
  const poolId = header(req, 'x-aglit-model-account-pool-id'), limitHeader = header(req, 'x-aglit-team-daily-token-limit');
  const dailyTokenLimit = limitHeader && /^[1-9][0-9]{0,14}$/.test(limitHeader) ? Number(limitHeader) : NaN;
  // team-v2 adds the requesting computer's verified owner email (and an optional per-user cap) to the signature.
  const version = header(req, 'x-aglit-signature-version');
  const userEmail = version === 'team-v2' ? header(req, 'x-aglit-team-user-email') : undefined;
  const userLimitHeader = version === 'team-v2' ? header(req, 'x-aglit-team-user-daily-token-limit') : undefined;
  const userDailyTokenLimit = userLimitHeader === undefined ? null
    : /^[1-9][0-9]{0,14}$/.test(userLimitHeader) ? Number(userLimitHeader) : NaN;
  const localDevice = getLocalSessionDeviceId();
  if (!(raw instanceof Buffer) || !raw.length || raw.length > (catalogRequest ? 8192 : MAX_BODY_BYTES) || !timestamp || !nonce ||
      !/^[0-9a-f-]{36}$/i.test(nonce) || !workerId || !signature || !teamId || !teamDeviceId ||
      !Number.isSafeInteger(dailyTokenLimit) || !localDevice || poolId !== `device:${localDevice}` ||
      (version !== 'team-v1' && version !== 'team-v2') || header(req, 'x-aglit-signature-algorithm') !== 'RSA-SHA256' ||
      version === 'team-v2' && (!userEmail || userEmail.length > 320 || userEmail !== userEmail.toLowerCase() ||
        !/^[^\s@]+@[^\s@]+$/.test(userEmail) || Number.isNaN(userDailyTokenLimit)) ||
      header(req, 'x-aglit-signed-path') !== route)
    return deny(res, 401, 'team_pool_dispatch_invalid', 'Invalid team pool dispatch.');
  const at = Date.parse(timestamp);
  if (!Number.isFinite(at) || Math.abs(Date.now() - at) > MAX_SKEW_MS)
    return deny(res, 401, 'team_pool_dispatch_invalid', 'Team pool dispatch expired.');
  const bodySha256 = createHash('sha256').update(raw).digest('hex');
  if (header(req, 'x-aglit-body-sha256') !== bodySha256)
    return deny(res, 401, 'team_pool_dispatch_invalid', 'Team pool dispatch body mismatch.');
  // Same canonical form the account server signs for team-v1/team-v2 (models-worker.ts).
  const canonical = [
    'method=POST', `path=${route}`, `timestamp=${timestamp}`, `nonce=${nonce}`,
    `workerId=${workerId}`, `bodySha256=${bodySha256}`,
    `teamId=${JSON.stringify(teamId)}`, `teamPoolId=${JSON.stringify(poolId)}`,
    `teamDeviceId=${JSON.stringify(teamDeviceId)}`, `teamDailyTokenLimit=${JSON.stringify(dailyTokenLimit)}`,
    ...(userEmail ? [`teamUserEmail=${JSON.stringify(userEmail)}`, `teamUserDailyTokenLimit=${JSON.stringify(userDailyTokenLimit)}`] : []),
  ].join('\n');
  if (!verifyWorkerIdentitySignature(canonical, signature).ok)
    return deny(res, 401, 'team_pool_dispatch_invalid', 'Team pool dispatch signature rejected.');
  const guard = new RemoteRequestReplayGuard(path.join(storage.userDataPath, 'security', 'team-model-pool-nonces'));
  await guard.cleanup();
  if (!await guard.claim(workerId, nonce, at + MAX_SKEW_MS)) return deny(res, 409, 'team_pool_dispatch_replayed', 'Replayed dispatch.');

  const hosting = (await readHosting(storage.userDataPath))?.teams.find(team => team.teamId === teamId);
  if (!hosting) return deny(res, 403, 'team_pool_not_hosted', 'This computer does not host the Aglit Account Pool for this team.');

  if (catalogRequest) {
    const cancellation = new AbortController();
    const signal = AbortSignal.any([cancellation.signal, AbortSignal.timeout(15_000)]);
    // These are read-only account/catalog checks. A timeout returns no capability;
    // it never releases an in-flight inference or retries a provider mutation.
    const boundedRead = async <T>(read: () => Promise<T>): Promise<T> => {
      signal.throwIfAborted();
      let stop: () => void = () => undefined;
      const aborted = new Promise<never>((_resolve, reject) => {
        stop = () => reject(new Error('Pool catalog read expired'));
        signal.addEventListener('abort', stop, { once: true });
        if (signal.aborted) stop();
      });
      try { return await Promise.race([Promise.resolve().then(read), aborted]); }
      finally { signal.removeEventListener('abort', stop); }
    };
    const close = () => { if (!res.writableEnded) cancellation.abort(); };
    res.once('close', close);
    try {
      const body = JSON.parse(raw.toString('utf8'));
      if (body?.catalog === 'hosted' && Object.keys(body).length === 1) {
        const { userModelConnections } = await import('../../../../packages/desktop-app/api/src/services/provider/user-model-connections');
        const service = await boundedRead(() => userModelConnections(storage));
        const pool = await boundedRead(() => service.hostedPool(hosting.connectionId));
        const models = pool.models.filter(model => /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(model.id))
          .map(({ id, provider }) => ({ id, provider, ...(pool.claudeCodeModels?.includes(id) ? { claudeCode: true } : {}) }));
        const current = (await boundedRead(() => readHosting(storage.userDataPath)))?.teams.find(team => team.teamId === teamId);
        if (!models.length || getLocalSessionDeviceId() !== localDevice || current?.connectionId !== hosting.connectionId)
          throw Error('Hosted pool catalog unavailable');
        res.setHeader('Cache-Control', 'no-store');
        res.status(200).json({ models });
        return true;
      }
      if (!body || typeof body !== 'object' || Array.isArray(body) ||
          Object.keys(body).some(key => !['models', 'client_version'].includes(key)) ||
          !Array.isArray(body.models) || !body.models.length || body.models.length > 32 ||
          body.models.some((id: unknown) => typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)) ||
          new Set(body.models).size !== body.models.length ||
          body.client_version !== undefined && (typeof body.client_version !== 'string' ||
            !/^[A-Za-z0-9.+_-]{1,80}$/.test(body.client_version)))
        return deny(res, 400, 'team_pool_request_invalid', 'Invalid team pool catalog request.');
      const { userModelConnections } = await import('../../../../packages/desktop-app/api/src/services/provider/user-model-connections');
      const { readCodexBackendModelCatalog } = await loadCodexModelCatalog();
      const service = await boundedRead(() => userModelConnections(storage));
      const credential = await boundedRead(() => service.accessCredential(body.models[0], hosting.connectionId, nonce));
      if (credential.provider !== 'codex' || credential.baseUrl !== 'https://chatgpt.com/backend-api/codex' ||
          !credential.upstreamAccountId) throw Error('Native pool catalog capability unavailable');
      const assertCurrent = async () => {
        signal.throwIfAborted();
        const currentHosting = (await boundedRead(() => readHosting(storage.userDataPath)))?.teams.find(team => team.teamId === teamId);
        if (getLocalSessionDeviceId() !== localDevice || currentHosting?.connectionId !== hosting.connectionId)
          throw Error('Original pool host changed');
        const current = await boundedRead(() => service.accessCredential(body.models[0], hosting.connectionId, nonce));
        if (current.ownerId !== credential.ownerId || current.accountId !== credential.accountId ||
            current.provider !== credential.provider || current.baseUrl !== credential.baseUrl ||
            current.apiKey !== credential.apiKey || current.upstreamAccountId !== credential.upstreamAccountId)
          throw Error('Original pool account changed');
      };
      const catalog = await readCodexBackendModelCatalog({ accessToken: credential.apiKey,
        accountId: credential.upstreamAccountId, signal, assertOwner: assertCurrent,
        ...(body.client_version ? { clientVersion: body.client_version } : {}) });
      const allowed = new Set(body.models);
      const models = catalog.models.filter(entry => entry.visibility === 'list' && allowed.has(entry.slug));
      if (!models.length) throw Error('Native pool catalog capability unavailable');
      await assertCurrent();
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({ ...catalog, models });
    } catch {
      deny(res, 503, 'team_pool_catalog_unavailable', 'The native Aglit Account Pool catalog is unavailable.');
    } finally {
      cancellation.abort();
      res.off('close', close);
    }
    return true;
  }

  const currentUsage = (await readUsage(storage.userDataPath))[teamId] ?? [];
  const now = Date.now();
  const teamRetryAt = quotaRetryAt(currentUsage, dailyTokenLimit, now);
  const userRetryAt = userEmail && userDailyTokenLimit !== null
    ? quotaRetryAt(currentUsage, userDailyTokenLimit, now, userEmail) : null;
  if (teamRetryAt !== null || userRetryAt !== null) {
    const retryAt = Math.max(teamRetryAt ?? now, userRetryAt ?? now);
    res.setHeader('Retry-After', String(Math.ceil((retryAt - now) / 1000)));
    const reset = new Date(retryAt).toISOString();
    const teamLimitReached = teamRetryAt !== null && teamRetryAt === retryAt;
    console.info('[Model pool dispatch measurement]', {
      measurementId: createHash('sha256').update(nonce, 'utf8').digest('hex'),
      phase: 'pre_attempt_rejection',
      outcome: teamLimitReached ? 'team_quota_exhausted' : 'team_user_quota_exhausted',
      status: 429,
    });
    if (teamLimitReached) {
      return deny(res, 429, 'team_quota_exhausted', 'This team has used its daily Aglit Account Pool allowance. Retry after ' + reset + '.');
    }
    return deny(res, 429, 'team_user_quota_exhausted', 'You have used your daily Aglit Account Pool allowance. Retry after ' + reset + '.');
  }

  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw.toString('utf8'));
    const { validateNativeModelResponse } = await import('../../../../packages/desktop-app/api/src/routers/model-connections-router');
    const { connection_id: _ignored, team_id: _team, ...request } = body;
    validateNativeModelResponse(request);
    if ((request.metadata as { aglit_protocol?: string } | undefined)?.aglit_protocol === 'anthropic-messages' &&
        (request.input as { model?: string } | undefined)?.model !== request.model) throw Error('Pool model mismatch');
    body = request;
  } catch {
    return deny(res, 400, 'team_pool_request_invalid', 'Invalid model request.');
  }

  const cancellation = new AbortController();
  const close = () => { if (!res.writableEnded) cancellation.abort(); };
  res.once('close', close);
  let result: Awaited<ReturnType<Awaited<ReturnType<typeof import('../../../../packages/desktop-app/api/src/services/provider/user-model-connections').userModelConnections>>['dispatch']>> | undefined;
  try {
    const { prepareSelectedUserModelConnection } = await import('../../../../packages/desktop-app/api/src/services/provider/model-connection-broker');
    const { userModelConnections } = await import('../../../../packages/desktop-app/api/src/services/provider/user-model-connections');
    await prepareSelectedUserModelConnection(storage);
    const service = await userModelConnections(storage);
    result = hosting.connectionId.startsWith('local:team-pool:')
      ? await (await service.hostedPool(hosting.connectionId, String(body.model))).dispatch(body as never, cancellation.signal)
      : await service.dispatch({ ...body, connection_id: hosting.connectionId } as never, cancellation.signal);
    console.info('[TeamModelPool] Serving team dispatch', { teamId, teamDeviceId, userEmail: userEmail ?? null, model: body.model, status: result.response.status });
    res.status(result.response.status);
    const retryAfter = result.response.headers.get('retry-after');
    if (retryAfter && /^[\x20-\x7e]{1,64}$/.test(retryAfter)) res.setHeader('Retry-After', retryAfter);
    res.setHeader('Content-Type', result.response.headers.get('content-type') ?? 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    const streaming = Boolean(result.response.headers.get('content-type')?.includes('text/event-stream'));
    if (streaming) res.flushHeaders();
    const usage = new UsageMeter(!streaming);
    if (!result.response.body) throw Error('Model response missing');
    for await (const bytes of result.response.body as unknown as AsyncIterable<Uint8Array>) {
      usage.push(bytes);
      if (!res.write(bytes)) await new Promise<void>((resolve, reject) => {
        const done = () => { res.off('drain', drained); res.off('close', closed); };
        const drained = () => { done(); resolve(); }, closed = () => { done(); reject(Error('Model client closed')); };
        res.once('drain', drained); res.once('close', closed);
      });
    }
    res.end();
    if (result.response.ok) await recordUsage(storage.userDataPath, teamId, usage.finish(), userEmail);
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'unknown';
    console.warn('[TeamModelPool] Team dispatch failed', { teamId, model: body.model, error: reason });
    if (reason === 'preferred-unavailable' || reason === 'Model connection unavailable') {
      // No pool account can run this model now (usage limit reached or signed out). Name the
      // model and, when known, the reset, so the requester stops retrying and can switch model.
      const model = typeof body.model === 'string' ? body.model : 'this model';
      const { earliestExhaustedCodexQuotaReset } = await import('../../../../packages/desktop-app/electron/codex-account-quota');
      const resetAt = /^gpt-/.test(model) ? earliestExhaustedCodexQuotaReset() : undefined;
      if (resetAt !== undefined && !res.headersSent) res.setHeader('Retry-After', String(Math.ceil((resetAt - Date.now()) / 1000)));
      deny(res, 429, 'team_pool_model_exhausted', 'Every Aglit Account Pool account that can run ' + model +
        ' has reached its usage limit or is signed out' + (resetAt !== undefined ? ' until ' + new Date(resetAt).toISOString() : '') +
        '. Choose another model, or add or reset an account.');
    } else deny(res, 503, 'team_pool_unavailable', 'The Aglit Account Pool is unavailable.');
  } finally {
    cancellation.abort();
    res.off('close', close);
    await result?.release().catch(() => undefined);
  }
  return true;
}
