import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { TimelineMessageIntegrityError } from './timeline-integrity-error';

const MAX_RECORD_BYTES = 512 * 1024;
const MAX_TAIL_BYTES = 1024 * 1024;
const MAX_CACHE_BYTES = 8 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 512;
const cache = new Map<string, { text: string; bytes: number }>();
let cacheBytes = 0;

export interface CodexTranscriptReference {
  version: 1;
  rollout: string;
  threadId: string;
  itemId: string;
  turnId: string;
  offset: number;
  length: number;
  sha256: string;
}

export class CodexTranscriptIntegrityError extends TimelineMessageIntegrityError {}

const digest = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const object = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/** Only session-owned native storage. Caller-supplied paths and shared account homes
 * are not a reason to retire the application's durable copy. */
function scopedRollout(sessionPath: string, relative: string): string {
  if (!/^\.codex-home\/\.codex\/(?:sessions\/\d{4}\/\d{2}\/\d{2}|archived_sessions)\/rollout-[a-zA-Z0-9_.-]+\.jsonl$/.test(relative)) {
    throw new Error('Unsupported session-owned Codex rollout');
  }
  const key = sessionPath + '\0' + relative;
  const now = Date.now();
  const proven = provenRollouts.get(key);
  if (proven !== undefined && now - proven < ROLLOUT_PROOF_REUSE_MS) return path.join(sessionPath, ...relative.split('/'));
  let current = sessionPath;
  for (const component of relative.split('/')) {
    current = path.join(current, component);
    if (fs.lstatSync(current).isSymbolicLink()) throw new Error('Symlinked Codex history');
  }
  // Page reads open the same rollout repeatedly; reuse the component walk briefly.
  // The final open keeps O_NOFOLLOW, so the file itself is still checked every time.
  if (provenRollouts.size >= 4096) provenRollouts.clear();
  provenRollouts.set(key, now);
  return current;
}
const ROLLOUT_PROOF_REUSE_MS = 2000;
const provenRollouts = new Map<string, number>();

function openRollout(sessionPath: string, relative: string): { fd: number; stat: fs.BigIntStats } {
  let resolved: string;
  try {
    resolved = scopedRollout(sessionPath, relative);
  } catch (error) {
    // Native archive renames the rollout without changing its contents.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || relative.includes('/archived_sessions/')) throw error;
    resolved = scopedRollout(sessionPath, '.codex-home/.codex/archived_sessions/' + path.posix.basename(relative));
  }
  const fd = fs.openSync(resolved, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Invalid Codex rollout');
    return { fd, stat };
  } catch (error) { fs.closeSync(fd); throw error; }
}

function readBytes(fd: number, offset: number, length: number): Buffer {
  const bytes = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const count = fs.readSync(fd, bytes, read, length - read, offset + read);
    if (!count) throw new Error('Codex rollout was truncated');
    read += count;
  }
  return bytes;
}

function verifyThread(fd: number, size: number, threadId: string): void {
  const blocks: Buffer[] = [];
  let total = 0, newline = -1;
  while (total < Math.min(size, MAX_RECORD_BYTES)) {
    const block = readBytes(fd, total, Math.min(8192, size - total, MAX_RECORD_BYTES - total));
    blocks.push(block); total += block.length;
    const index = block.indexOf(10);
    if (index >= 0) { newline = total - block.length + index; break; }
  }
  if (newline < 0) throw new Error('Incomplete native thread identity');
  const head = Buffer.concat(blocks);
  const record = JSON.parse(head.subarray(0, newline).toString('utf8'));
  if (record.type !== 'session_meta' || (record.payload?.id ?? record.payload?.session_id) !== threadId ||
      !['0.177.3', '0.166.0', '0.159.2', '0.155.1'].includes(record.payload?.cli_version)) {
    throw new Error('Unsupported or mismatched native thread');
  }
}

function assistantRecord(bytes: Buffer): { threadId: string; turnId: string; itemId: string; text: string } | null {
  const record = JSON.parse(bytes.toString('utf8'));
  const event = record.payload, item = event?.item;
  if (record.type !== 'event_msg' || event?.type !== 'item_completed' || item?.type !== 'AgentMessage' ||
      typeof event.thread_id !== 'string' || typeof event.turn_id !== 'string' || typeof item.id !== 'string' ||
      !Array.isArray(item.content) || !item.content.length ||
      item.content.some((part: any) => part?.type !== 'Text' || typeof part.text !== 'string')) return null;
  return { threadId: event.thread_id, turnId: event.turn_id, itemId: item.id,
    text: item.content.map((part: { text: string }) => part.text).join('') };
}

/** Capture a byte-range reference only after the exact displayed text is durable.
 * A bounded tail probe happens once per completed item, never per streamed token.
 * Unsupported versions, rewritten image links, delayed flushes and old CLI paths
 * keep the normal application transcript. Existing history is never rewritten. */
export function referenceCodexTranscriptEntry<T extends { role: string; content?: unknown; metadata?: Record<string, any> }>(
  sessionPath: string, entry: T, binding: unknown
): T & { codexTranscript?: CodexTranscriptReference } {
  if (entry.role !== 'assistant' || typeof entry.content !== 'string' || !entry.content ||
      !object(binding) || typeof binding.threadId !== 'string' || typeof binding.rolloutPath !== 'string' ||
      typeof entry.metadata?.providerItemId !== 'string' || entry.metadata.providerItemId.length > 256 ||
      entry.metadata.providerThreadId !== binding.threadId || typeof entry.metadata.providerTurnId !== 'string' ||
      Buffer.byteLength(JSON.stringify({ ...entry, content: '' })) > MAX_RECORD_BYTES - 4096) return entry;
  const relative = path.relative(sessionPath, binding.rolloutPath).split(path.sep).join('/');
  let fd: number | undefined;
  try {
    const opened = openRollout(sessionPath, relative); fd = opened.fd;
    const size = Number(opened.stat.size);
    verifyThread(fd, size, binding.threadId);
    const start = Math.max(0, size - MAX_TAIL_BYTES);
    const tail = readBytes(fd, start, size - start);
    let begin = start === 0 ? 0 : tail.indexOf(10) + 1;
    if (start !== 0 && begin === 0) return entry;
    let match: CodexTranscriptReference | undefined;
    for (let end = tail.indexOf(10, begin); end >= 0; end = tail.indexOf(10, begin)) {
      const bytes = tail.subarray(begin, end);
      if (bytes.length <= MAX_RECORD_BYTES && bytes.includes(Buffer.from('"item_completed"')) &&
          bytes.includes(Buffer.from(JSON.stringify(entry.metadata.providerItemId)))) {
        const item = assistantRecord(bytes);
        if (item?.threadId === binding.threadId && item.itemId === entry.metadata.providerItemId && item.turnId === entry.metadata.providerTurnId && item.text === entry.content) {
          if (match) return entry;
          match = { version: 1, rollout: relative, threadId: item.threadId, turnId: item.turnId,
            itemId: item.itemId, offset: start + begin, length: bytes.length, sha256: digest(bytes) };
        }
      }
      begin = end + 1;
    }
    return match ? { ...entry, content: '', codexTranscript: match } : entry;
  } catch {
    // Failure to prove native durability must retain the complete existing text.
    return entry;
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}

/** Hydrate only the referenced native record. No global discovery, provider launch,
 * full-thread replay or transcript copy. Cache is bounded by entries and bytes;
 * each page reuses at most eight native descriptors and closes them afterward. */
export function createCodexTranscriptReader(sessionPath: string) {
  const sources = new Map<string, { fd: number; stat: fs.BigIntStats; threads: Set<string> }>();
  const close = (): void => {
    for (const source of sources.values()) fs.closeSync(source.fd);
    sources.clear();
  };
  const read = (reference: unknown): string => {
    try {
      if (!object(reference) || reference.version !== 1 || typeof reference.rollout !== 'string' ||
          typeof reference.threadId !== 'string' || typeof reference.itemId !== 'string' || typeof reference.turnId !== 'string' ||
          !Number.isSafeInteger(reference.offset) || reference.offset < 0 ||
          !Number.isSafeInteger(reference.length) || reference.length < 1 || reference.length > MAX_RECORD_BYTES ||
          typeof reference.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(reference.sha256) ||
          reference.rollout.length > 512 || reference.threadId.length > 256 || reference.itemId.length > 256 || reference.turnId.length > 256 ||
          Object.keys(reference).some(key => !['version', 'rollout', 'threadId', 'itemId', 'turnId', 'offset', 'length', 'sha256'].includes(key))) throw new Error('Invalid native history reference');
      let opened = sources.get(reference.rollout);
      if (!opened) {
        if (sources.size >= 8) {
          const oldest = sources.keys().next().value!;
          fs.closeSync(sources.get(oldest)!.fd); sources.delete(oldest);
        }
        opened = { ...openRollout(sessionPath, reference.rollout), threads: new Set<string>() };
        sources.set(reference.rollout, opened);
      }
      const fd = opened.fd;
      const size = Number(opened.stat.size);
      if (reference.offset + reference.length > size) throw new Error('Truncated native history');
      const key = JSON.stringify([sessionPath, reference, opened.stat.dev.toString(), opened.stat.ino.toString(),
        opened.stat.mtimeNs.toString(), opened.stat.ctimeNs.toString(), size]);
      const cached = cache.get(key);
      if (cached) { cache.delete(key); cache.set(key, cached); return cached.text; }
      if (!opened.threads.has(reference.threadId)) {
        verifyThread(fd, size, reference.threadId);
        opened.threads.add(reference.threadId);
      }
      const bytes = readBytes(fd, reference.offset, reference.length);
      if (digest(bytes) !== reference.sha256) throw new Error('Native history digest mismatch');
      const item = assistantRecord(bytes);
      if (!item || item.threadId !== reference.threadId || item.turnId !== reference.turnId || item.itemId !== reference.itemId) {
        throw new Error('Native history item identity mismatch');
      }
      const entry = { text: item.text, bytes: Buffer.byteLength(item.text) };
      cache.set(key, entry); cacheBytes += entry.bytes;
      while (cache.size > MAX_CACHE_ENTRIES || cacheBytes > MAX_CACHE_BYTES) {
        const oldest = cache.keys().next().value!;
        cacheBytes -= cache.get(oldest)!.bytes; cache.delete(oldest);
      }
      return item.text;
    } catch (error) {
      throw new CodexTranscriptIntegrityError('Cannot load referenced Codex message: ' +
        (error instanceof Error ? error.message : String(error)));
    }
  };
  return { read, close };
}

export function readCodexTranscript(sessionPath: string, reference: unknown): string {
  const reader = createCodexTranscriptReader(sessionPath);
  try { return reader.read(reference); } finally { reader.close(); }
}
