import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export type SessionHint = { text: string; everyToolCalls: number };

export function parseSessionHints(value: unknown): SessionHint[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.length || value.length > 10 ||
      value.some(h => !h || typeof h !== 'object' ||
        Object.keys(h).some(k => k !== 'text' && k !== 'everyToolCalls') ||
        typeof h.text !== 'string' || !h.text.trim() || h.text.length > 1000 ||
        !Number.isSafeInteger(h.everyToolCalls) || h.everyToolCalls < 1 || h.everyToolCalls > 10000)) {
    throw Error('Supply 1–10 hints with text (1–1000 characters) and everyToolCalls (integer 1–10000).');
  }
  return value.map(h => ({text:h.text.trim(), everyToolCalls:h.everyToolCalls}));
}

// Immutable per chat. Never mutate employee defaults or share reminders between sessions.
const cache = new Map<string, Promise<SessionHint[]>>();
const filename = 'session-hints.json';
export async function installSessionHints(directory: string, hints: SessionHint[]) {
  const path = join(directory, filename);
  try {
    await writeFile(path, JSON.stringify(hints), {mode:0o600, flag:'wx'});
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    if (await readFile(path, 'utf8') !== JSON.stringify(hints)) throw Error('Chat already has different hints.');
  }
  cache.delete(directory);
}

export function readSessionHints(directory: string): Promise<SessionHint[]> {
  const existing = cache.get(directory);
  if (existing) return existing;
  const pending = readFile(join(directory, filename), 'utf8')
    .then(raw => parseSessionHints(JSON.parse(raw)) ?? [])
    .catch(error => {
      if (error.code !== 'ENOENT') {
        cache.delete(directory);
        console.warn('Unable to load this chat’s scheduled hints.');
      }
      return [];
    });
  if (cache.size >= 1024) cache.delete(cache.keys().next().value!);
  cache.set(directory, pending);
  return pending;
}

const counts = new Map<string, number>();
export function dueSessionHints(directory: string, hints: SessionHint[]) {
  if (!hints.length) return [];
  const count = (counts.get(directory) ?? 0) + 1;
  counts.delete(directory);
  if (counts.size >= 1024) counts.delete(counts.keys().next().value!);
  counts.set(directory, count);
  return hints.filter(h => count % h.everyToolCalls === 0);
}
