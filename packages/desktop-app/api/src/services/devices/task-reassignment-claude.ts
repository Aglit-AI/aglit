import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { MAX_HISTORY_BYTES, type CodexHistorySnapshot } from '@aglit-ai/runtime-api/provider/codex-history-transfer';
import { parseTimelineLine } from '@aglit-ai/runtime-api/node/conversations/session-timeline-entry-codec';
import { buildChunkFileName, SESSION_TIMELINE_VERSION, type SessionTimelineManifest } from '@aglit-ai/runtime-api/node/conversations/session-timeline-manifest';
import { readClaudeSessionId } from '../provider/claude-code-invocation';

const incomplete = () => Error('The saved Claude conversation is incomplete or changed. Finish saving the chat on this computer before moving it.');
const tooLarge = () => Error('The saved Claude conversation exceeds the 64 MiB transfer limit. Continue in the original chat.');

function regular(file: string, limit: number) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || fs.realpathSync(file) !== file) throw incomplete();
  if (stat.size > limit) throw tooLarge();
  return stat;
}

/**
 * Only the already authorized Aglit session is in scope. Never search Claude's
 * account-wide projects folder or accept a transcript path from the caller.
 * Write the same message pairs as the portable history importer. Tool activity
 * stays in the authenticated source scrollback, never as executable requests.
 */
export function exportClaudeConversation(session: string, thread: string, asText: boolean): CodexHistorySnapshot {
  try {
    return buildSnapshot(session, thread, asText);
  } catch (error) {
    // Parser errors may quote private conversation content.
    if (error instanceof Error && error.message === tooLarge().message) throw error;
    throw incomplete();
  }
}

function buildSnapshot(session: string, thread: string, asText: boolean): CodexHistorySnapshot {
  regular(path.join(session, 'claude-code-session.json'), 16 * 1024);
  if (readClaudeSessionId(session) !== thread) throw incomplete();
  const directory = path.join(session, 'timeline');
  const file = path.join(directory, 'manifest.json');
  regular(file, 1024 * 1024);
  const original = fs.readFileSync(file, 'utf8');
  const manifest = JSON.parse(original) as SessionTimelineManifest;
  if (manifest.version !== SESSION_TIMELINE_VERSION || !Array.isArray(manifest.chunks)) throw incomplete();

  let sequence = 1, remaining = MAX_HISTORY_BYTES, input = MAX_HISTORY_BYTES;
  let hasUser = false;
  const records: string[] = [];
  const append = (timestamp: string, type: string, payload: object) => {
    const line = JSON.stringify({ timestamp, type, payload }) + '\n';
    remaining -= Buffer.byteLength(line);
    if (remaining < 0) throw tooLarge();
    records.push(line);
  };
  for (const chunk of manifest.chunks) {
    if (!Number.isSafeInteger(chunk.chunkId) || chunk.chunkId < 0) throw incomplete();
    const chunkPath = path.join(directory, buildChunkFileName(chunk.chunkId));
    const start = sequence;
    if (!chunk.entryCount && chunk.chunkId === manifest.activeChunkId && !fs.existsSync(chunkPath)) continue;
    input -= regular(chunkPath, input).size;
    for (const line of fs.readFileSync(chunkPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const raw = JSON.parse(line);
      if (raw.sequence !== sequence++) throw incomplete();
      if (raw.role !== 'user' && raw.role !== 'assistant') continue;
      if (raw.timelineUserEntryDigest !== undefined) {
        const digest = raw.timelineUserEntryDigest;
        if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) throw incomplete();
        input -= regular(path.join(directory, 'user-entries', digest + '.json'), input).size;
      }
      if (raw.codexTranscript || raw.timelineToolEntryDigest) throw incomplete();
      const entry = parseTimelineLine(line, chunkPath);
      if (!entry || typeof entry.content !== 'string' || !Number.isFinite(Date.parse(entry.timestamp))) throw incomplete();
      if (entry.hidden) continue;
      if (raw.metadata?.timelineCompacted) throw incomplete();
      const { timestamp, role, content } = entry;
      if (!records.length) append(timestamp, 'session_meta', {
        id: thread, timestamp, cwd: '.', originator: 'aglit', cli_version: '0.0.0',
        source: 'cli', model_provider: 'openai', history_mode: 'legacy',
      });
      const user = role === 'user';
      if (user && content.trim()) hasUser = true;
      append(timestamp, 'event_msg', { type: user ? 'user_message' : 'agent_message', message: content });
      append(timestamp, 'response_item', { type: 'message', role,
        content: [{ type: user ? 'input_text' : 'output_text', text: content }] });
    }
    if (sequence - start !== chunk.entryCount) throw incomplete();
  }
  if (!hasUser || sequence !== manifest.nextSequence || fs.readFileSync(file, 'utf8') !== original ||
      readClaudeSessionId(session) !== thread) throw incomplete();
  const text = records.join('');
  const sha256 = createHash('sha256').update(text).digest('hex');
  return { version: 1, sourceThreadId: thread, sha256,
    ...(asText ? { text } : { bytes: Buffer.from(text).toString('base64') }) };
}
