import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { Readable } from 'node:stream';
import { litellmWorkerSource } from './litellm-worker-source';
import { objectToolParameters } from '../../../provider/response-tools.cjs';

/** Native/backend composition supplies this binding after account authorization.
 * Renderer claims, environment variables and model prefixes are never admission.
 */
export type LiteLLMAccountBinding = Readonly<{
  ownerId: string;
  accountId: string;
  provider: string;
  baseUrl: string;
  apiKey: string;
  upstreamAccountId?: string;
  /** Native credential broker only; never a request-body option. */
  credentialKind?: 'grok-cli-oauth'|'github-copilot';
  models: readonly Readonly<{ id: string; gatewayModel: string }>[];
}>;

export type LiteLLMAccountTransport = {
  dispatch(body: Buffer, signal?: AbortSignal, protocol?: 'responses'|'chat-completions'): Promise<{ response: Response; rejectedRevision?: string; release(): Promise<void> }>;
  close(): void;
};

const denied = (reason = '') => Object.assign(new Error('Connected account inference unavailable' + (reason ? ': ' + reason : '')), { code: 'ACCOUNT_INFERENCE_DENIED' });
const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
// Credentials, routing and callbacks are exclusively native configuration.
const responseFields = new Set([
  'model', 'input', 'instructions', 'tools', 'tool_choice', 'parallel_tool_calls',
  'stream', 'stream_options', 'temperature', 'top_p', 'max_output_tokens',
  'reasoning', 'text', 'include', 'store', 'metadata', 'previous_response_id',
  'truncation', 'service_tier', 'prompt_cache_key', 'prompt_cache_retention',
  'context_management', 'safety_identifier', 'background', 'client_metadata',
]);
const chatFields=new Set(['model','messages','tools','tool_choice','parallel_tool_calls','stream','stream_options','temperature','top_p','max_tokens','max_completion_tokens','stop','seed','response_format','reasoning_effort','user','store','metadata','service_tier']);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value);

function assertHarnessTools(tools: unknown, depth = 0, budget = { count: 0 }): void {
  if (tools === undefined) return;
  if (!Array.isArray(tools) || tools.length > 512 || depth > 8) throw denied();
  for (const tool of tools) {
    const value = record(tool);
    if (!value || ++budget.count > 512) throw denied();
    if (value.type === 'namespace') { if (!validId(value.name)) throw denied(); assertHarnessTools(value.tools, depth + 1, budget); }
    else if (value.type === 'custom') {
      const format = value.format === undefined ? { type: 'text' } : record(value.format);
      if (!validId(value.name) || !format || (format.type !== 'text' &&
          (format.type !== 'grammar' || !['lark', 'regex'].includes(String(format.syntax)) ||
           typeof format.definition !== 'string' || !format.definition.length))) throw denied('invalid custom harness tool');
    }
    else if (value.type !== 'function' || !validId(value.name) || !record(value.parameters))
      throw denied('unsupported harness tool type ' + (/^[a-z_]{1,40}$/.test(String(value.type)) ? value.type : 'unknown'));
    else value.parameters = objectToolParameters(value.parameters);
  }
}

function connection(binding: LiteLLMAccountBinding, scope: { ownerId: string; accountId: string; provider: string }) {
  if (!binding || binding.ownerId !== scope.ownerId || binding.accountId !== scope.accountId ||
      binding.provider !== scope.provider || typeof binding.apiKey !== 'string' || !binding.apiKey.trim() ||
      binding.apiKey.length > 65536 || /[\x00-\x1f\x7f]/.test(binding.apiKey) ||
      !['codex', 'openai', 'anthropic', 'gemini', 'xai', 'openrouter', 'ollama', 'meta'].includes(binding.provider) ||
      binding.provider === 'codex' && !validId(binding.upstreamAccountId) ||
      !Array.isArray(binding.models) || binding.models.length > 512) throw denied();
  const url = new URL(binding.baseUrl);
  if (binding.credentialKind==='grok-cli-oauth' && (binding.provider!=='xai'||url.href!=='https://cli-chat-proxy.grok.com/v1'))throw denied();
  if (binding.credentialKind==='github-copilot' && (binding.provider!=='openai'||url.protocol!=='https:'||url.port||url.pathname!=='/'||
      !['api.githubcopilot.com','api.individual.githubcopilot.com','api.business.githubcopilot.com','api.enterprise.githubcopilot.com'].includes(url.hostname)))throw denied();
  if(binding.credentialKind!==undefined&&!['grok-cli-oauth','github-copilot'].includes(binding.credentialKind))throw denied();
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1')) ||
      url.username || url.password || url.search || url.hash ||
      binding.provider === 'codex' && url.href !== 'https://chatgpt.com/backend-api/codex') throw denied();
  const models = new Map<string, string>();
  for (const model of binding.models) {
    if (!validId(model.id) || !validId(model.gatewayModel) || models.has(model.id)) throw denied();
    models.set(model.id, model.gatewayModel);
  }
  return { url: url.href, apiKey: binding.apiKey, upstreamAccountId: binding.upstreamAccountId, credentialKind: binding.credentialKind, models };
}

type WorkerJob = { chunks: AsyncIterator<Buffer>; done: Promise<number>; cancel(): void; diagnostics(): Record<string, unknown> };
const workerEnvironment = (python: string) =>
  // No ambient API keys, OAuth tokens, proxy configuration or user Python modules.
  ({ PATH: path.dirname(python), ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}) });
const SHARED_WORKER_IDLE_MS = 10 * 60 * 1000;
/** A Windows venv python.exe is a redirector: terminating it alone leaves the real
 * interpreter running. End the whole tree so an abandoned worker cannot linger. */
function killWorker(child: ReturnType<typeof spawn>) {
  if (process.platform === 'win32' && child.pid && child.exitCode === null) {
    const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    const killer = spawn(taskkill, ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    killer.once('error', () => { child.kill('SIGKILL'); });
    return;
  }
  child.kill('SIGKILL');
}
const SHARED_WORKER_LINE_MAX_BYTES = 64 * 1048576;

/** Dedicated interpreter for requests that must flip a process-global SDK switch. */
function isolatedJob(python: string, envelope: string): WorkerJob {
  const child = spawn(python, ['-I', '-u', '-c', litellmWorkerSource], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env: workerEnvironment(python) });
  let settle: (code: number) => void = () => {};
  const done = new Promise<number>(resolve => { settle = resolve; });
  child.once('error', () => settle(1));
  child.once('close', code => settle(code ?? 1));
  child.stdin.on('error', () => { killWorker(child); });
  child.stdin.end(envelope);
  return { chunks: child.stdout[Symbol.asyncIterator](), done, cancel: () => { killWorker(child); }, diagnostics: () => ({ shared: false }) };
}

type SharedWorker = { request(envelope: string): WorkerJob; ready: Promise<boolean> };
const sharedWorkers = new Map<string, SharedWorker>();
/** One long-lived LiteLLM interpreter per Python runtime. Importing LiteLLM costs
 * seconds of CPU and ~200 MB; paying it per model call starved busy devices.
 * Requests are multiplexed by id; credentials still travel per request on stdin. */
function sharedWorker(python: string): SharedWorker {
  const existing = sharedWorkers.get(python);
  if (existing) return existing;
  const child = spawn(python, ['-I', '-u', '-c', litellmWorkerSource, 'serve'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env: workerEnvironment(python) });
  type Pending = { push(chunk: Buffer): void; end(code: number): void };
  const pending = new Map<number, Pending>();
  let next = 1, buffered: Buffer = Buffer.alloc(0), dead = false, idle: ReturnType<typeof setTimeout> | undefined;
  // Timing only (no request content) for diagnosing a worker that never answers.
  const spawnedAt = Date.now();
  let readyAt = 0, lastFrameAt = 0, frames = 0;
  let settleReady!: (ready: boolean) => void;
  const ready = new Promise<boolean>(resolve => { settleReady = resolve; });
  const bootTimeout = setTimeout(() => fail(), 60_000);
  bootTimeout.unref?.();
  const hold = (on: boolean) => {
    // Never keep a CLI process alive just because an idle worker exists.
    for (const handle of [child, child.stdin, child.stdout] as unknown as { ref?(): void; unref?(): void }[]) {
      if (on) handle.ref?.(); else handle.unref?.();
    }
  };
  const fail = () => {
    if (dead) return;
    dead = true;
    clearTimeout(bootTimeout);
    clearTimeout(idle);
    settleReady(false);
    if (sharedWorkers.get(python) === worker) sharedWorkers.delete(python);
    for (const entry of pending.values()) entry.end(1);
    pending.clear();
    killWorker(child);
  };
  const arm = () => {
    if (pending.size || dead) return;
    hold(false);
    if (idle) clearTimeout(idle);
    idle = setTimeout(() => { if (!pending.size) fail(); }, SHARED_WORKER_IDLE_MS);
    idle.unref?.();
  };
  child.on('error', fail);
  child.on('close', fail);
  child.stdin.on('error', fail);
  child.stdout.on('data', (chunk: Buffer) => {
    buffered = buffered.length ? Buffer.concat([buffered, chunk]) : chunk;
    let split: number;
    while ((split = buffered.indexOf(10)) >= 0) {
      const line = buffered.subarray(0, split);
      buffered = buffered.subarray(split + 1);
      let frame: { id?: unknown; body?: unknown; end?: unknown; ready?: unknown };
      try { frame = JSON.parse(line.toString('utf8')); } catch { fail(); return; }
      frames++; lastFrameAt = Date.now();
      if (frame?.ready === true) {
        readyAt = lastFrameAt;
        clearTimeout(bootTimeout);
        settleReady(true);
        arm();
        continue;
      }
      const target = typeof frame?.id === 'number' ? pending.get(frame.id) : undefined;
      if (!target) continue;
      if (typeof frame.body === 'string') target.push(Buffer.from(frame.body, 'utf8'));
      else if (Number.isInteger(frame.end)) { pending.delete(frame.id as number); target.end(frame.end as number); arm(); }
    }
    if (buffered.length > SHARED_WORKER_LINE_MAX_BYTES) fail();
  });
  const worker: SharedWorker = {
    ready,
    request(envelope) {
      if (dead) throw denied();
      if (idle) { clearTimeout(idle); idle = undefined; }
      hold(true);
      const id = next++;
      const requestedAt = Date.now();
      let requestFrames = 0;
      const items: Buffer[] = [];
      let finished = false, waiting: ((result: IteratorResult<Buffer>) => void) | undefined;
      let settle: (code: number) => void = () => {};
      const done = new Promise<number>(resolve => { settle = resolve; });
      pending.set(id, {
        push(chunk) { requestFrames++; if (waiting) { const wake = waiting; waiting = undefined; wake({ value: chunk, done: false }); } else items.push(chunk); },
        end(code) {
          if (finished) return;
          finished = true; settle(code);
          if (waiting) { const wake = waiting; waiting = undefined; wake({ value: undefined, done: true }); }
        },
      });
      const chunks: AsyncIterator<Buffer> = {
        next: () => items.length ? Promise.resolve({ value: items.shift() as Buffer, done: false })
          : finished ? Promise.resolve({ value: undefined, done: true })
          : new Promise(resolve => { waiting = resolve; }),
      };
      child.stdin.write('{"id":' + id + ',"envelope":' + envelope + '}\n');
      const diagnostics = () => ({ shared: true, pid: child.pid, workerAgeMs: Date.now() - spawnedAt,
        readyAfterMs: readyAt ? readyAt - spawnedAt : null, lastFrameAgoMs: lastFrameAt ? Date.now() - lastFrameAt : null,
        workerFrames: frames, requestFrames, requestAgeMs: Date.now() - requestedAt, inFlight: pending.size });
      return { chunks, done, diagnostics, cancel: () => {
        if (dead || !pending.has(id)) return;
        child.stdin.write(JSON.stringify({ id, cancel: true }) + '\n');
        // A healthy worker acknowledges a cancellation at once. One that does not is
        // wedged; keeping it would send every later request into the same hang, so
        // replace it (this ends its other in-flight requests, which are stuck too).
        setTimeout(() => {
          if (!pending.has(id)) return;
          console.warn('[LiteLLMAccountTransport] Shared worker ignored a cancellation; replacing it', diagnostics());
          fail();
        }, 5000).unref?.();
      } };
    },
  };
  sharedWorkers.set(python, worker);
  return worker;
}

/** Validate the Python environment with the same worker that will serve inference. */
export async function prepareLiteLLMAccountWorker(python: string): Promise<void> {
  if (!path.isAbsolute(python) || !await sharedWorker(python).ready) throw denied('worker-start');
}

/** One transport per admitted owner/account. OAuth and protected storage remain
 * with the platform. LiteLLM owns provider translation; Codex owns the tool loop.
 * The caller must release in finally after consuming or abandoning the stream.
 */
export function createLiteLLMAccountTransport(deps: {
  ownerId: string;
  accountId: string;
  provider: string;
  signal: AbortSignal;
  /** Native-owned Python venv containing the pinned LiteLLM SDK. No public server. */
  python: string;
  /** Platform-owned, credential-free preparation of the private model runtime. */
  prepare?(): Promise<unknown>;
  assertOwner(): Promise<unknown>;
  /** Fresh protected account catalog and actual provider credential. */
  readBinding(): Promise<LiteLLMAccountBinding>;
}): LiteLLMAccountTransport {
  if (![deps.ownerId, deps.accountId, deps.provider].every(validId)) throw denied('invalid-account-scope');
  if (deps.signal.aborted) throw denied('account-closed');
  if (!path.isAbsolute(deps.python)) throw denied('worker-path');
  const lifetime = new AbortController();
  const stop = () => lifetime.abort();
  deps.signal.addEventListener('abort', stop, { once: true });
  if (deps.signal.aborted) stop();
  const live = async () => {
    lifetime.signal.throwIfAborted();
    await deps.assertOwner();
    lifetime.signal.throwIfAborted();
  };
  return {
    close() { stop(); deps.signal.removeEventListener('abort', stop); },
    async dispatch(body, signal, protocol='responses') {
      let release: (() => Promise<void>) | undefined;
      let stage = 'request-validation';
      try {
        if (!Buffer.isBuffer(body) || !body.length) throw denied();
        // Snapshot before the first await: callers cannot change the admitted model.
        const payload = record(JSON.parse(body.toString('utf8')));
        if (!['responses','chat-completions'].includes(protocol)||!payload || !validId(payload.model) || Object.keys(payload).some(key => !(protocol==='responses'?responseFields:chatFields).has(key))) throw denied();
        // LiteLLM can execute remote MCP tools itself. The Codex harness is the
        // sole tool/approval owner; its declared function/custom tools may enter.
        stage = 'harness-tools';
        if (protocol === 'responses' && payload.tools !== undefined) {
          // Only the fixed, standalone Codex image operation can run upstream.
          // Do not accept nested tools, provider options or remote MCP servers.
          const single = Array.isArray(payload.tools) && payload.tools.length === 1 ? record(payload.tools[0]) : null;
          const image = deps.provider === 'codex' && single?.type === 'image_generation' &&
            Object.keys(single).length === 1 && payload.tool_choice === 'required' &&
            payload.store === false && payload.stream === false;
          if (!image) assertHarnessTools(payload.tools);
        }
        else if(payload.tools!==undefined){if(!Array.isArray(payload.tools)||payload.tools.length>512)throw denied();
          for(const tool of payload.tools){const value=record(tool),fn=record(value?.function);if(value?.type!=='function'||!fn||!validId(fn.name)||!record(fn.parameters))throw denied();fn.parameters=objectToolParameters(fn.parameters);}}
        if (signal?.aborted) throw denied();
        stage = 'account-binding';
        await live();
        let admitted = connection(await deps.readBinding(), deps);
        // The watchdog below lives as long as the stream; give it the model id, not the
        // parsed request, so the conversation copy is collectable once sent to the worker.
        const requestedModel = payload.model as string;
        let model = admitted.models.get(requestedModel);
        if (!model) throw denied();
        if (deps.prepare) {
          stage = 'runtime-preparation';
          await deps.prepare();
          await live();
          admitted = connection(await deps.readBinding(), deps);
          model = admitted.models.get(requestedModel);
          if (!model) throw denied();
        }
        await live();
        const controller = new AbortController();
        const abort = () => controller.abort();
        lifetime.signal.addEventListener('abort', abort, { once: true });
        signal?.addEventListener('abort', abort, { once: true });
        if (lifetime.signal.aborted || signal?.aborted) abort();
        const timeout = setTimeout(abort, 300000);
        stage = 'worker-start';
        const envelope = JSON.stringify({ binding: { provider: deps.provider, model, baseUrl: admitted.url,
          apiKey: admitted.apiKey, upstreamAccountId: admitted.upstreamAccountId, credentialKind: admitted.credentialKind }, protocol, request: payload });
        // Codex chat-completions flips a process-global LiteLLM switch, so it keeps a
        // dedicated interpreter. Everything else shares one warm worker.
        const job = deps.provider === 'codex' && protocol === 'chat-completions'
          ? isolatedJob(deps.python, envelope) : sharedWorker(deps.python).request(envelope);
        const terminate = () => { job.cancel(); };
        controller.signal.addEventListener('abort', terminate, { once: true });
        if (controller.signal.aborted) terminate();
        let exitCode: number | null = null;
        const exited = job.done.then(code => { exitCode = code; });
        let verifiedAt = 0;
        const assertCurrent = async () => {
          await live();
          const latest = connection(await deps.readBinding(), deps);
          // The upstream already admitted this request. A normal OAuth rotation
          // supplies the next request's bearer while the current response drains.
          if (latest.url !== admitted.url || latest.credentialKind !== admitted.credentialKind ||
              latest.upstreamAccountId !== admitted.upstreamAccountId ||
              latest.models.get(requestedModel) !== model || controller.signal.aborted) throw denied();
          verifiedAt = Date.now();
        };
        // Streams emit many chunks per second; re-reading protected credentials for
        // each one burned CPU. The 1s watchdog still aborts on revocation.
        const recentlyCurrent = async () => {
          if (controller.signal.aborted) throw denied('stream-aborted');
          if (Date.now() - verifiedAt >= 1000) await assertCurrent();
        };
        let checking = false;
        const watchdog = setInterval(() => { if (!checking) { checking = true;
          void assertCurrent().catch(abort).finally(() => { checking = false; }); } }, 1000);
        let released = false;
        release = async () => {
          if (released) return;
          released = true;
          abort(); clearTimeout(timeout); clearInterval(watchdog);
          lifetime.signal.removeEventListener('abort', abort);
          signal?.removeEventListener('abort', abort);
          controller.signal.removeEventListener('abort', terminate);
          // A cancelled shared request ends promptly; never hang release on a wedged worker.
          await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 10000).unref?.())]);
        };
        stage = 'worker-response';
        const output = job.chunks;
        let pending = Buffer.alloc(0), split = -1;
        while ((split = pending.indexOf(10)) < 0) {
          const next = await output.next();
          if (next.done) {
            console.warn('[LiteLLMAccountTransport] Worker ended before its response head', {
              provider: deps.provider, protocol, aborted: controller.signal.aborted, exitCode, ...job.diagnostics() });
            throw denied();
          }
          if (pending.length + next.value.length > 4 * 1048576) throw denied();
          pending = Buffer.concat([pending, next.value]);
        }
        if (split > 4096) throw denied();
        const head = JSON.parse(pending.subarray(0, split).toString('utf8'));
        if (!Number.isInteger(head.status) || head.status < 200 || head.status > 599 ||
            !record(head.headers) || Object.keys(head.headers).some(key => !['content-type', 'retry-after'].includes(key))) throw denied();
        // Identity evidence only. Never log the upstream body, account or endpoint.
        if (deps.provider === 'xai' && /^grok-[A-Za-z0-9._-]{1,80}$/.test(requestedModel)) {
          console.info('[LiteLLMAccountTransport] Grok route', {requestedModel, status:head.status,
            responseModel:head.modelMatch===true ? requestedModel : head.modelMatch===false ? 'mismatch' : 'unconfirmed'});
        }
        const initial = pending.subarray(split + 1);
        stage = 'account-revalidation';
        await assertCurrent();
        const stream = Readable.from((async function* () {
          try {
            if (initial.length) { await recentlyCurrent(); yield initial; }
            for (;;) { const next = await output.next(); if (next.done) break;
              await recentlyCurrent(); yield next.value; }
            await exited;
            if (controller.signal.aborted) throw denied('stream-aborted');
            if (head.status < 400 && exitCode !== 0) {
              // Only a failed worker after a successful head can signal a
              // truncated response. Revocation and cancellation remain fatal.
              await assertCurrent();
              throw Object.assign(new Error('Model worker stopped during response'), {
                code: 'ACCOUNT_INFERENCE_STREAM_INTERRUPTED',
              });
            }
          } finally { await release?.(); }
        })());
        const response = new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status: head.status, headers: head.headers });
        return { response, release, ...(head.status === 401 && deps.provider === 'codex'
          ? { rejectedRevision: createHash('sha256').update(admitted.apiKey).digest('hex') } : {}) };
      } catch (error) {
        await release?.();
        if ((error as { code?: string })?.code === 'ACCOUNT_INFERENCE_DENIED' && error instanceof Error && error.message.includes(': ')) throw error;
        throw denied(stage);
      }
    },
  };
}
