import { readCodexTranscript } from './codex-transcript-reader';
import { TimelineMessageIntegrityError } from './timeline-integrity-error';
import fs from 'fs';
import path from 'path';
import { createHash, randomUUID } from 'crypto';
import type { SessionTimelineLogEntry } from './session-timeline-log';

export const MAX_TIMELINE_ENTRY_BYTES = 512 * 1024;
const MAX_TIMELINE_STRING_LENGTH = 64 * 1024;

const compactTimelineValue = (value: unknown, depth = 0): unknown => {
  if (typeof value === 'string') {
    return value.length <= MAX_TIMELINE_STRING_LENGTH
      ? value
      : `${value.slice(0, MAX_TIMELINE_STRING_LENGTH)}\n[Timeline value truncated; full tool data remains in the session artifact.]`;
  }
  if (value === null || typeof value !== 'object') return value;
  if (depth >= 12) return '[Timeline value omitted at maximum depth]';
  if (Array.isArray(value)) {
    return value.slice(0, 100).map(item => compactTimelineValue(item, depth + 1));
  }
  const compacted: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>).slice(0, 100)) {
    compacted[key] = compactTimelineValue(child, depth + 1);
  }
  return compacted;
};

export class TimelineUserMessageIntegrityError extends TimelineMessageIntegrityError {}

const userEntryPath = (chunkPath: string, digest: string): string =>
  path.join(path.dirname(chunkPath), 'user-entries', digest + '.json');

export const serializeTimelineEntry = (
  entry: SessionTimelineLogEntry,
  chunkPath: string
): string => {
  const original = JSON.stringify(entry);
  const originalBytes = Buffer.byteLength(original);
  if (originalBytes <= MAX_TIMELINE_ENTRY_BYTES) return original;
  if (entry.role === 'user') {
    // Bound the timeline index, not the user's text. The complete entry is durable
    // before its index is appended and every timeline reader hydrates it losslessly.
    const digest = createHash('sha256').update(original).digest('hex');
    const fullPath = userEntryPath(chunkPath, digest);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    const temporary = fullPath + '.tmp-' + randomUUID();
    fs.writeFileSync(temporary, original, 'utf8');
    fs.renameSync(temporary, fullPath);
    return JSON.stringify({
      role: entry.role,
      timestamp: entry.timestamp,
      sequence: entry.sequence,
      timelineUserEntryDigest: digest,
    });
  }

  if (entry.role === 'tool') {
    // Large tool payloads have one lossless body, referenced by the timeline index.
    const digest = createHash('sha256').update(original).digest('hex');
    const target = path.join(path.dirname(chunkPath), 'tool-entries', digest + '.json');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temporary = target + '.tmp-' + randomUUID();
    fs.writeFileSync(temporary, original, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporary, target);
    return JSON.stringify({ role: entry.role, timestamp: entry.timestamp, sequence: entry.sequence,
      tool_use_id: entry.tool_use_id, timelineToolEntryDigest: digest });
  }

  const compacted = compactTimelineValue(entry) as SessionTimelineLogEntry;
  const metadata =
    compacted.metadata && typeof compacted.metadata === 'object'
      ? (compacted.metadata as Record<string, unknown>)
      : {};
  compacted.metadata = {
    ...metadata,
    timelineCompacted: true,
    originalTimelineBytes: originalBytes,
  } as SessionTimelineLogEntry['metadata'];
  const compactedJson = JSON.stringify(compacted);
  if (Buffer.byteLength(compactedJson) <= MAX_TIMELINE_ENTRY_BYTES) return compactedJson;

  return JSON.stringify({
    role: compacted.role,
    timestamp: compacted.timestamp,
    sequence: compacted.sequence,
    ...(typeof compacted.tool_name === 'string' ? { tool_name: compacted.tool_name } : {}),
    ...(typeof compacted.toolName === 'string' ? { toolName: compacted.toolName } : {}),
    ...(typeof compacted.tool_use_id === 'string' ? { tool_use_id: compacted.tool_use_id } : {}),
    ...(typeof compacted.is_error === 'boolean' ? { is_error: compacted.is_error } : {}),
    content:
      typeof compacted.content === 'string'
        ? compacted.content.slice(0, MAX_TIMELINE_STRING_LENGTH)
        : '[Oversized timeline entry compacted; full tool data remains in the session artifact.]',
    metadata: {
      timelineCompacted: true,
      originalTimelineBytes: originalBytes,
      ...(typeof metadata.toolUseFileName === 'string'
        ? { toolUseFileName: metadata.toolUseFileName }
        : {}),
      ...(typeof metadata.toolUseFilePath === 'string'
        ? { toolUseFilePath: metadata.toolUseFilePath }
        : {}),
    },
  });
};

export const parseTimelineLine = (
  line: string,
  chunkPath: string,
  readNativeContent?: (reference: unknown) => string
): SessionTimelineLogEntry | null => {
  let entry: SessionTimelineLogEntry & { timelineUserEntryDigest?: string; timelineToolEntryDigest?: string; codexTranscript?: unknown };
  try {
    entry = JSON.parse(line);
  } catch (error) {
    if (error instanceof TimelineUserMessageIntegrityError) throw error;
    return null;
  }
  if (
    !entry ||
    typeof entry !== 'object' ||
    typeof entry.sequence !== 'number' ||
    !Number.isFinite(entry.sequence) ||
    typeof entry.role !== 'string' ||
    typeof entry.timestamp !== 'string'
  )
    return null;
  if (entry.timelineUserEntryDigest !== undefined) {
    const digest = entry.timelineUserEntryDigest;
    if (entry.role !== 'user' || !/^[a-f0-9]{64}$/.test(digest)) {
      throw new TimelineUserMessageIntegrityError('Invalid lossless user timeline reference');
    }
    try {
      const original = fs.readFileSync(userEntryPath(chunkPath, digest), 'utf8');
      if (createHash('sha256').update(original).digest('hex') !== digest) {
        throw new Error('User message digest mismatch');
      }
      const full = JSON.parse(original) as SessionTimelineLogEntry;
      if (
        full.role !== 'user' ||
        full.sequence !== entry.sequence ||
        full.timestamp !== entry.timestamp
      )
        throw new Error('User message identity mismatch');
      return full;
    } catch (error) {
      throw new TimelineUserMessageIntegrityError(
        'Cannot load the complete user message: ' +
          (error instanceof Error ? error.message : String(error))
      );
    }
  }
  if (entry.timelineToolEntryDigest !== undefined) {
    const digest = entry.timelineToolEntryDigest;
    if (entry.role !== 'tool' || !/^[a-f0-9]{64}$/.test(digest)) {
      throw new TimelineMessageIntegrityError('Invalid tool timeline reference');
    }
    try {
      const original = fs.readFileSync(path.join(path.dirname(chunkPath), 'tool-entries', digest + '.json'), 'utf8');
      if (createHash('sha256').update(original).digest('hex') !== digest) throw new Error('Tool result digest mismatch');
      const full = JSON.parse(original) as SessionTimelineLogEntry;
      if (full.role !== entry.role || full.sequence !== entry.sequence || full.timestamp !== entry.timestamp ||
          full.tool_use_id !== entry.tool_use_id) throw new Error('Tool result identity mismatch');
      return full;
    } catch (error) {
      throw new TimelineMessageIntegrityError('Cannot load the complete tool result: ' +
        (error instanceof Error ? error.message : String(error)));
    }
  }
  if (entry.codexTranscript !== undefined) {
    if (entry.role !== 'assistant' || entry.content !== '') {
      throw new TimelineMessageIntegrityError('Invalid Codex transcript receipt');
    }
    const { codexTranscript, ...receipt } = entry;
    return { ...receipt, content: readNativeContent
      ? readNativeContent(codexTranscript)
      : readCodexTranscript(path.dirname(path.dirname(chunkPath)), codexTranscript) };
  }
  return entry;
};
