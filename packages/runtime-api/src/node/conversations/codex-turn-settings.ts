import fs from 'node:fs';
import type { FileHandle } from 'node:fs/promises';

type TurnSettings = { model?: string; reasoningEffort?: string };
const MAX_TAIL_BYTES = 8 * 1024 * 1024;
const MAX_HEADER_BYTES = 512 * 1024;
const MAX_CACHED_ROLLOUTS = 12;
const contextType = Buffer.from('"type":"turn_context"');
const cache = new Map<string, { revision: string; turns: ReadonlyMap<string, TurnSettings> }>();

async function readRange(file: FileHandle, offset: number, length: number) {
  const bytes = Buffer.allocUnsafe(length);
  let read = 0;
  while (read < length) {
    const result = await file.read(bytes, read, length - read, offset + read);
    if (!result.bytesRead) break;
    read += result.bytesRead;
  }
  return bytes.subarray(0, read);
}

/** The caller verifies that the rollout belongs to the authorized native history owner. */
export async function readCodexTurnSettings(rollout: string, threadId: string): Promise<ReadonlyMap<string, TurnSettings>> {
  const turns = new Map<string, TurnSettings>();
  const file = await fs.promises.open(rollout, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1) return turns;
    const revision = [threadId, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
    const cached = cache.get(rollout);
    cache.delete(rollout);
    if (cached?.revision === revision) {
      cache.set(rollout, cached);
      return cached.turns;
    }
    const offset = Math.max(0, stat.size - MAX_TAIL_BYTES);
    const tail = await readRange(file, offset, stat.size - offset);
    const header = offset ? await readRange(file, 0, Math.min(stat.size, MAX_HEADER_BYTES)) : tail;
    const headerEnd = header.indexOf(10);
    if (headerEnd < 0 || headerEnd > MAX_HEADER_BYTES) return turns;
    const identity = JSON.parse(header.toString('utf8', 0, headerEnd));
    if (identity.type !== 'session_meta' || (identity.payload?.id ?? identity.payload?.session_id) !== threadId)
      return turns;

    // Skip partial first and final lines. Search bytes for the native record
    // discriminator before decoding JSON so large transcript items stay opaque.
    const firstLineEnd = offset ? tail.indexOf(10) : -1;
    if (offset && firstLineEnd < 0) return turns;
    let position = firstLineEnd + 1;
    while ((position = tail.indexOf(contextType, position)) !== -1) {
      const start = tail.lastIndexOf(10, position) + 1;
      const end = tail.indexOf(10, position);
      if (end < 0) break;
      position = end + 1;
      if (end - start > MAX_HEADER_BYTES) continue;
      try {
        const record = JSON.parse(tail.toString('utf8', start, end));
        const event = record.payload;
        if (record.type !== 'turn_context' || typeof event?.turn_id !== 'string') continue;
        const model = typeof event.model === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(event.model) ? event.model : undefined;
        const effort = typeof event.effort === 'string' && /^[a-z][a-z0-9_-]{0,23}$/.test(event.effort) ? event.effort : undefined;
        if (model || effort) turns.set(event.turn_id, {
          ...(model ? { model } : {}), ...(effort ? { reasoningEffort: effort } : {}),
        });
      } catch {
        // The writer can still be finishing a record; ignore malformed context.
      }
    }
    cache.set(rollout, { revision, turns });
    while (cache.size > MAX_CACHED_ROLLOUTS) cache.delete(cache.keys().next().value!);
    return turns;
  } finally {
    await file.close();
  }
}

