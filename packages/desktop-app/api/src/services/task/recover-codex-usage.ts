import { createReadStream } from 'node:fs';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

type Chat = { taskId: string; employeeId: string; sessionId: string };
type Sample = {
  threadId: string; turnId: string; cumulativeTokens: number; model: string; recordedAt: number;
  inputTokens: number; outputTokens: number; cachedInputTokens: number | null;
};

const safeId = (id: string) => /^[a-zA-Z0-9_-]+$/.test(id);
const count = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0;

// Only the original task chat is eligible. Never follow a link into another chat.
export async function recoverCodexUsage(directory: string, chat: Chat, deviceId: string) {
  if (!deviceId || !safeId(chat.employeeId) || !safeId(chat.sessionId)) return [];
  if (!(await lstat(directory)).isDirectory()) return [];
  const config = JSON.parse(await readFile(join(directory, 'session-config.json'), 'utf8'));
  if (config.taskId !== chat.taskId || config.employeeId !== chat.employeeId ||
      config.deviceId !== deviceId || (config.sessionId ?? chat.sessionId) !== chat.sessionId) return [];
  const root = join(directory, '.codex-home', '.codex', 'sessions');
  if (await realpath(root) !== resolve(await realpath(directory), '.codex-home', '.codex', 'sessions')) return [];
  const files: string[] = [];
  async function visit(folder: string, depth: number): Promise<void> {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (depth < 3 && entry.isDirectory() && /^\d+$/.test(entry.name)) {
        await visit(join(folder, entry.name), depth + 1);
      } else if (depth === 3 && entry.isFile() && /^rollout-.*\.jsonl$/.test(entry.name)) {
        files.push(join(folder, entry.name));
      }
    }
  }
  await visit(root, 0);
  // Multiple rollouts may contain the same resumed context. Avoid guessing attribution.
  if (files.length !== 1) return [];
  const file = files[0];
  const before = await lstat(file);
  if (!before.isFile() || Date.now() - before.mtimeMs < 60_000) return [];
  const stream = createReadStream(file);
  const rows = new Map<number, Sample>();
  let threadId = '', turnId = '', model = '';
  try {
    for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
      if (!/session_meta|turn_context|token_count/.test(line.slice(0, 160))) continue;
      const { type, payload, timestamp } = JSON.parse(line);
      if (type === 'session_meta') {
        if (threadId || typeof payload.id !== 'string' || !safeId(payload.id) ||
            !file.endsWith('-' + payload.id + '.jsonl')) return [];
        threadId = payload.id;
      } else if (type === 'turn_context') {
        turnId = payload.turn_id;
        model = payload.model;
      } else if (type === 'event_msg' && payload?.type === 'token_count') {
        const total = payload.info?.total_token_usage?.total_tokens;
        const last = payload.info?.last_token_usage;
        if (!last || !total || rows.has(total)) continue;
        const { input_tokens: input, output_tokens: output, cached_input_tokens: cached } = last;
        if (!input && !output) continue;
        if (!threadId || typeof turnId !== 'string' || !turnId || typeof model !== 'string' || !model ||
            !count(total) || !count(input) || !count(output) ||
            (cached != null && (!count(cached) || cached > input))) return [];
        // Use only the last request. The running total identifies duplicate notifications.
        const recordedAt = Date.parse(timestamp);
        if (!Number.isFinite(recordedAt)) return [];
        rows.set(total, { threadId, turnId, model, cumulativeTokens: total, recordedAt,
          inputTokens: input, outputTokens: output, cachedInputTokens: cached ?? null });
      }
    }
  } finally {
    stream.destroy();
  }
  const after = await lstat(file);
  if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) return [];
  return [...rows.values()];
}
