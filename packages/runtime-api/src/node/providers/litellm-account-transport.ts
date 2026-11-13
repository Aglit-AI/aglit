import { spawn } from 'node:child_process';
import path from 'node:path';
import { Readable } from 'node:stream';
import { litellmWorkerSource } from './litellm-worker-source';
import { objectToolParameters } from '../../../provider/response-tools.cjs';
import { MODEL_REQUEST_MAX_BYTES } from './model-request-limits';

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
  dispatch(body: Buffer, signal?: AbortSignal, protocol?: 'responses'|'chat-completions'): Promise<{ response: Response; release(): Promise<void> }>;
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
  if (![deps.ownerId, deps.accountId, deps.provider].every(validId) || deps.signal.aborted || !path.isAbsolute(deps.python)) throw denied();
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
        if (!Buffer.isBuffer(body) || body.length === 0 || body.length > MODEL_REQUEST_MAX_BYTES) throw denied();
        // Snapshot before the first await: callers cannot change the admitted model.
        const payload = record(JSON.parse(body.toString('utf8')));
        if (!['responses','chat-completions'].includes(protocol)||!payload || !validId(payload.model) || Object.keys(payload).some(key => !(protocol==='responses'?responseFields:chatFields).has(key))) throw denied();
        // LiteLLM can execute remote MCP tools itself. The Codex harness is the
        // sole tool/approval owner; its declared function/custom tools may enter.
        stage = 'harness-tools';
        if(protocol==='responses' && payload.tools!==undefined)assertHarnessTools(payload.tools);
        else if(payload.tools!==undefined){if(!Array.isArray(payload.tools)||payload.tools.length>512)throw denied();
          for(const tool of payload.tools){const value=record(tool),fn=record(value?.function);if(value?.type!=='function'||!fn||!validId(fn.name)||!record(fn.parameters))throw denied();fn.parameters=objectToolParameters(fn.parameters);}}
        if (signal?.aborted) throw denied();
        stage = 'account-binding';
        await live();
        let admitted = connection(await deps.readBinding(), deps);
        let model = admitted.models.get(payload.model);
        if (!model) throw denied();
        if (deps.prepare) {
          stage = 'runtime-preparation';
          await deps.prepare();
          await live();
          admitted = connection(await deps.readBinding(), deps);
          model = admitted.models.get(payload.model);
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
        const child = spawn(deps.python, ['-I', '-u', '-c', litellmWorkerSource], {
          stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
          // No ambient API keys, OAuth tokens, proxy configuration or user Python modules.
          env: { PATH: path.dirname(deps.python), ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}) },
        });
        const terminate = () => { child.kill('SIGKILL'); };
        controller.signal.addEventListener('abort', terminate, { once: true });
        if (controller.signal.aborted) terminate();
        let failure: Error | undefined;
        let exitCode: number | null = null;
        child.on('error', () => { failure = denied(); });
        child.stdin.on('error', () => { failure = denied(); terminate(); });
        const exited = new Promise<void>(resolve => child.once('close', code => { exitCode = code; resolve(); }));
        const assertCurrent = async () => {
          await live();
          const latest = connection(await deps.readBinding(), deps);
          if (latest.url !== admitted.url || latest.apiKey !== admitted.apiKey || latest.upstreamAccountId !== admitted.upstreamAccountId ||
              latest.models.get(payload.model as string) !== model || controller.signal.aborted) throw denied();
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
          await exited;
        };
        child.stdin.end(JSON.stringify({ binding: { provider: deps.provider, model, baseUrl: admitted.url,
          apiKey: admitted.apiKey, upstreamAccountId: admitted.upstreamAccountId, credentialKind: admitted.credentialKind }, protocol, request: payload }));
        stage = 'worker-response';
        const output = child.stdout[Symbol.asyncIterator]();
        let pending = Buffer.alloc(0), split = -1;
        while ((split = pending.indexOf(10)) < 0) {
          const next = await output.next();
          if (next.done || pending.length + next.value.length > 4 * 1048576) throw denied();
          pending = Buffer.concat([pending, next.value]);
        }
        if (split > 4096 || failure) throw denied();
        const head = JSON.parse(pending.subarray(0, split).toString('utf8'));
        if (!Number.isInteger(head.status) || head.status < 200 || head.status > 599 ||
            !record(head.headers) || Object.keys(head.headers).some(key => !['content-type', 'retry-after'].includes(key))) throw denied();
        const initial = pending.subarray(split + 1);
        stage = 'account-revalidation';
        await assertCurrent();
        const stream = Readable.from((async function* () {
          try {
            if (initial.length) { await assertCurrent(); yield initial; }
            for (;;) { const next = await output.next(); if (next.done) break;
              await assertCurrent(); yield next.value; }
            await exited;
            if (failure || controller.signal.aborted || head.status < 400 && exitCode !== 0) throw denied();
          } finally { await release?.(); }
        })());
        const response = new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status: head.status, headers: head.headers });
        return { response, release };
      } catch (error) {
        await release?.();
        if ((error as { code?: string })?.code === 'ACCOUNT_INFERENCE_DENIED' && error instanceof Error && error.message.includes(': ')) throw error;
        throw denied(stage);
      }
    },
  };
}
