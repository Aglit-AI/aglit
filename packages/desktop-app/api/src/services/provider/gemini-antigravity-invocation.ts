import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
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
  sessionPath: string;
  resumeTurnId?: string;
  model: string;
  prompt: string;
  instructions?: string;
  signal?: AbortSignal;
}

// Gemini dispatch is stateless. Keep the exact input locally until its response completes.
const pendingFile = (directory: string) => path.join(directory, 'gemini-pending-turn.json');
export function readGeminiPendingTurn(directory: string): { turnId: string; model: string; prompt: string } | null {
  try {
    const file = pendingFile(directory);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || (process.platform !== 'win32' &&
        (stat.uid !== process.getuid?.() || stat.mode & 0o077))) return null;
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return typeof value?.turnId === 'string' && typeof value.model === 'string' &&
      typeof value.prompt === 'string' ? value : null;
  } catch { return null; }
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
  const stderr = new EventEmitter();
  const file = pendingFile(options.sessionPath);
  let turn = options.resumeTurnId ? readGeminiPendingTurn(options.sessionPath) : null;
  if (options.resumeTurnId && (turn?.turnId !== options.resumeTurnId || turn.model !== options.model)) {
    throw new Error('The interrupted Gemini turn has changed');
  }
  if (!turn) {
    turn = { turnId: randomUUID(), model: options.model, prompt: options.prompt };
    const temp = file + '.' + turn.turnId;
    try {
      fs.writeFileSync(temp, JSON.stringify(turn), { mode: 0o600, flag: 'wx', flush: true });
      fs.renameSync(temp, file);
    } finally { fs.rmSync(temp, { force: true }); }
  }
  const turnId = turn.turnId;
  const body: Request = {
    connection_id: options.connectionId,
    model: options.model,
    input: turn.prompt,
    instructions: options.instructions ?? null,
    stream: true,
  };
  const service = await userModelConnections(options.storage);
  const stream = Readable.from((async function* () {
    const decoder = new TextDecoder();
    let pending = '';
    let reply = '';
    let dispatched: Awaited<ReturnType<typeof service.dispatch>> | undefined;
    try {
      dispatched = await service.dispatch(body, controller.signal);
      const reader = dispatched.response.body?.getReader();
      if (!dispatched.response.ok || !reader) throw new Error(`Gemini could not start (${dispatched.response.status})`);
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
          // The completion contains the whole answer, including streamed deltas.
          reply = event.type === 'response.completed' ? text : reply + text;
        }
      }
      if (!reply.trim()) throw new Error('Gemini returned no reply');
      if (QUOTA.test(reply)) throw new Error(reply);
      yield JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: reply }] } }) + '\n';
      if (readGeminiPendingTurn(options.sessionPath)?.turnId === turnId) fs.rmSync(file, { force: true });
      yield JSON.stringify({ type: 'result', subtype: 'success', is_error: false }) + '\n';
    } finally {
      options.signal?.removeEventListener('abort', stop);
      await dispatched?.release().catch(() => undefined);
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
    cleanup: async () => { stop(); stream.destroy(); },
    displayCommand: `gemini ${options.model}`,
    requiresContainer: false,
  };
}
