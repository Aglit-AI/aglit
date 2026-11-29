import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import type { RuntimeApi } from '@aglit-ai/types';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { ProviderInvocationHandle } from '../chat/chat-orchestrator-service';
import { userModelConnections } from './user-model-connections';

type Request = RuntimeApi.ModelResponseRequest;

export interface GeminiAntigravityInvocationOptions {
  storage: FileStorageManager;
  connectionId: string;
  model: string;
  prompt: string;
  instructions?: string;
  signal?: AbortSignal;
}

const QUOTA = /quota|usage limit|rate limit|\b429\b|resource exhausted/i;

function textFromEvent(event: Record<string, unknown>): string | null {
  if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') return event.delta;
  if (event.type !== 'response.completed') return null;
  const response = event.response as { output?: Array<{ content?: Array<{ text?: string }> }> } | undefined;
  const text = response?.output?.flatMap(item => item.content ?? []).map(part => part.text ?? '').join('');
  return text?.trim() ? text : null;
}

/** Runs one Gemini turn through the signed-in Antigravity account, not Codex. */
export async function spawnGeminiAntigravityInvocation(
  options: GeminiAntigravityInvocationOptions
): Promise<ProviderInvocationHandle> {
  if (!options.connectionId.trim()) throw new Error('Gemini needs an explicit model connection');
  if (!/^gemini-[A-Za-z0-9._-]{1,120}$/.test(options.model)) {
    throw new Error('Selected Gemini model is unavailable');
  }
  const controller = new AbortController();
  const stop = () => controller.abort();
  options.signal?.addEventListener('abort', stop, { once: true });
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  const body: Request = {
    connection_id: options.connectionId,
    model: options.model,
    input: options.prompt,
    instructions: options.instructions ?? null,
    stream: true,
  };
  const service = await userModelConnections(options.storage);
  const dispatched = await service.dispatch(body, controller.signal);
  const reader = dispatched.response.body?.getReader();
  if (!dispatched.response.ok || !reader) {
    await dispatched.release().catch(() => undefined);
    throw new Error(`Gemini could not start (${dispatched.response.status})`);
  }
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    options.signal?.removeEventListener('abort', stop);
    await dispatched.release().catch(() => undefined);
  };
  const stream = Readable.from((async function* () {
    const decoder = new TextDecoder();
    let pending = '';
    let replied = false;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        pending += decoder.decode(next.value, { stream: true });
        const lines = pending.split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const event = JSON.parse(line.slice(6)) as Record<string, unknown>;
          const text = textFromEvent(event);
          if (!text) continue;
          replied = true;
          if (QUOTA.test(text)) throw new Error(text);
          yield JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } }) + '\n';
        }
      }
      if (!replied) throw new Error('Gemini returned no reply');
      yield JSON.stringify({ type: 'result', subtype: 'success', is_error: false }) + '\n';
    } finally {
      await release();
    }
  })());
  stream.on('error', error => stderr.emit('data', Buffer.from((error instanceof Error ? error.message : 'Gemini failed') + '\n')));
  return {
    provider: 'gemini',
    stdout: stream,
    stderr,
    onExit: listener => { stream.once('end', () => listener(0, null)); stream.once('error', () => listener(1, null)); },
    onError: listener => { stream.once('error', error => listener(error instanceof Error ? error : new Error('Gemini failed'))); },
    kill: () => { stop(); stream.destroy(); },
    cleanup: async () => { stop(); await release(); },
    displayCommand: `gemini ${options.model}`,
    requiresContainer: false,
  };
}
