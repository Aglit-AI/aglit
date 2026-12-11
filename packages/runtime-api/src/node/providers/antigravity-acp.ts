import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { nativePrompt, nativeResponse, readReply, type TokenUsage } from './native-responses';
import type { RuntimeApi } from '@aglit-ai/types';
import type { LocalModelConnection } from './model-connection-service';

type Json = Record<string, any>;
type Request = RuntimeApi.ModelResponseRequest;

const agent = 'aglit-responses';
const ANTIGRAVITY_MODELS_TTL_MS = 30 * 60_000;
const ANTIGRAVITY_EMPTY_MODELS_TTL_MS = 10 * 60_000;
// Shared across connection instances: the catalog remounts the connection whenever
// the owner session changes, and the model list depends only on the CLI and its sign-in.
const antigravityModelCache = new Map<string, { until: number; models: LocalModelConnection['models'] }>();
const antigravityModelProbes = new Map<string, Promise<LocalModelConnection['models']>>();
const modelPattern = /^gemini-[a-z0-9.-]{1,100}$/i;
const quotaNotice = /^\n⚠ Individual quota reached\. Please upgrade your subscription to increase your limits\. Resets in (?:\d+[dhms]){1,4}\.\n$/;

async function inAcpSession<T>(command: string, signal: AbortSignal, work: (call: (
  method: string, params: Json
) => Promise<Json>, session: Json) => Promise<T>, bridge?: {
  onText(text: string): void;
}): Promise<T> {
  signal.throwIfAborted();
  const cwd = await mkdtemp(path.join(tmpdir(), 'aglit-antigravity-'));
  try {
    const agents = path.join(cwd, '.agents', 'agents');
    await mkdir(agents, { recursive: true });
    await writeFile(path.join(agents, agent + '.md'), [
      '---', 'name: ' + agent, 'description: Aglit chat inference',
      'tools: [send_message]', 'commandExecutionPolicy: "off"',
      'subagent: false', 'inheritMcp: false', 'inheritCustomizations: false', '---',
      'Aglit supplies the available function definitions. Aglit executes requests for these functions. Do not use any local tool to perform the requested action.',
    ].join('\n'), { mode: 0o600 });
    signal.throwIfAborted();
    // Only the CLI reads its cached OAuth session. Aglit neither exports nor loads its tokens.
    const env = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE,
      PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, SystemRoot: process.env.SystemRoot };
    const child = spawn(command, ['acp', '--sandbox', '--agent', agent, '--include-default-customizations=false'], {
      cwd, env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
    });
    const exited = new Promise<void>(resolve => child.once('close', () => resolve()));
    let sequence = 0;
    const pending = new Map<number, { resolve(value: Json): void; reject(error: Error): void }>();
    const rejectPending = (error: Error) => {
      for (const request of pending.values()) request.reject(error);
      pending.clear();
    };
    const stop = () => {
      rejectPending(Error('Antigravity session cancelled'));
      child.kill('SIGKILL');
    };
    signal.addEventListener('abort', stop, { once: true });
    child.once('error', () => rejectPending(Error('Antigravity CLI could not start')));
    child.once('exit', () => rejectPending(Error('Antigravity CLI disconnected')));
    child.stdin.on('error', () => rejectPending(Error('Antigravity CLI input closed')));
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    let sessionId: string | undefined;
    const send = (message: Json) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    lines.on('line', line => {
      let message: Json;
      try { message = JSON.parse(line); }
      catch { stop(); return; }
      if (message.method) {
        if (message.id !== undefined) {
          const permission = message.method === 'session/request_permission' &&
            message.params?.sessionId === sessionId;
          send(permission ? {
            id: message.id, result: { outcome: { outcome: 'cancelled' } },
          } : { id: message.id, error: { code: -32601, message: 'Action unavailable' } });
          return;
        }
        const update = message.params?.update;
        if (message.method === 'session/update' && message.params?.sessionId === sessionId &&
            update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text')
          bridge?.onText(update.content.text);
        return;
      }
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      if (message.error) request.reject(Error('Antigravity ACP request failed (' + Number(message.error.code) + ')'));
      else request.resolve(message.result ?? {});
    });
    const call = (method: string, params: Json) => {
      signal.throwIfAborted();
      return new Promise<Json>((resolve, reject) => {
        const id = ++sequence;
        pending.set(id, { resolve, reject });
        send({ id, method, params });
      });
    };
    try {
      const hello = await call('initialize', { protocolVersion: 1, clientCapabilities: {} });
      if (hello.protocolVersion !== 1)
        throw Error('Antigravity CLI protocol unsupported');
      const session = await call('session/new', {
        cwd, mcpServers: [],
      });
      if (typeof session.sessionId !== 'string') throw Error('Antigravity session unavailable');
      sessionId = session.sessionId;
      return await work(call, session);
    } finally {
      signal.removeEventListener('abort', stop);
      stop();
      lines.close();
      await exited;
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

function tokenUsage(value: Json | undefined): TokenUsage | undefined {
  if (!value || ![value.inputTokens, value.outputTokens, value.totalTokens].every(
    count => Number.isSafeInteger(count) && count >= 0) || value.totalTokens === 0) return;
  return { input_tokens: value.inputTokens, output_tokens: value.outputTokens, total_tokens: value.totalTokens };
}

export function antigravityConnection(options: {
  command: string;
  requireUsage?: boolean;
  assertOwner(): Promise<unknown>;
  lifetime: AbortSignal;
}) {
  const id = 'local:antigravity';
  return async (): Promise<LocalModelConnection> => {
    await options.assertOwner();
    let cache = antigravityModelCache.get(options.command);
    if (!cache || cache.until < Date.now()) {
      let probe = antigravityModelProbes.get(options.command);
      if (!probe) {
        // Shared by every connection instance, so a remount must not abort it and
        // cache an empty list; it is bounded by its own timeout instead.
        probe = inAcpSession(options.command, AbortSignal.timeout(12000),
          async (_call, session): Promise<LocalModelConnection['models']> =>
            (session.models?.availableModels ?? []).filter((value: Json) => modelPattern.test(value.modelId))
              .map((value: Json) => ({ id: value.modelId, name: value.name ?? value.modelId, provider: 'gemini' })))
          .catch(() => []).finally(() => { antigravityModelProbes.delete(options.command); });
        antigravityModelProbes.set(options.command, probe);
      }
      const models = await probe;
      // Each probe launches the full Antigravity CLI (about 1.5 cores for ~2 s), and the
      // catalog is resolved on every message send even when another provider is chosen.
      // The model list changes rarely; an empty result still reports unavailable.
      cache = { models, until: Date.now() + (models.length ? ANTIGRAVITY_MODELS_TTL_MS : ANTIGRAVITY_EMPTY_MODELS_TTL_MS) };
      antigravityModelCache.set(options.command, cache);
    }
    const models = cache.models;
    await options.assertOwner();
    return {
      id, kind: 'local', name: 'Google Antigravity CLI', available: models.length > 0, models,
      async dispatch(body, caller) {
        await options.assertOwner();
        if (!models.some(model => model.id === body.model)) throw Error('Antigravity model unavailable');
        if (body.previous_response_id) throw Error('Antigravity requires the full conversation');
        const signal = AbortSignal.any([caller, options.lifetime, AbortSignal.timeout(90000)]);
        let text = '';
        const { tools, toolRequired, prompt } = nativePrompt(body);
        const usage = await inAcpSession(options.command, signal, async (call, session) => {
          if (session.models?.currentModelId !== body.model)
            await call('session/set_model', { sessionId: session.sessionId, modelId: body.model });
          const result = await call('session/prompt', { sessionId: session.sessionId, prompt: [{ type: 'text', text: prompt }] });
          if (result.stopReason !== 'end_turn') throw Error('Antigravity turn did not finish');
          return tokenUsage(result.usage);
        }, { onText: value => { text += value; } });
        await options.assertOwner();
        signal.throwIfAborted();
        if (quotaNotice.test(text)) {
          return { response: Response.json({ error: {
            message: text.trim(), type: 'rate_limit_error', code: 'rate_limit_exceeded',
          } }, { status: 429 }), release: async () => {} };
        }
        if (options.requireUsage && !usage) throw Error('Antigravity usage unavailable');
        const reply = readReply(text, tools, toolRequired);
        if (!reply.tool && !reply.text.trim()) throw Error('Antigravity returned no reply');
        return { response: nativeResponse(body, reply.text, reply.tool, usage), release: async () => {} };
      },
    };
  };
}
