import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import type { FileStorageManager } from '../core/file-storage-manager';

// One-time fill of the Evaluation counters that only started with the Performance dialog:
// per-turn working time and turns the model ended with todos still open. Rebuilt from each
// chat's timeline (timestamps and message sources only, never text), for chats touched in the
// past BACKFILL_DAYS, and only for turns that ended before this computer's first live counter.
// Runs once per profile in the background; SQLite records completion.

// 2 adds tool + action per execution; rerunning is idempotent.
const BACKFILL_VERSION = 2;
// Steps inside a browser or computer-use script and provider lifecycle hooks are not tool calls.
const NOT_TOOL_CALLS = new Set(['open_automation', 'codex-lifecycle-hook']);
const BACKFILL_DAYS = 8;
const IDLE_GAP_MS = 60 * 60 * 1000;
const BATCH_SESSIONS = 40;
// Replies to the model's own questions and approvals stay inside its turn; their wait is not work.
const IN_TURN_REPLIES = new Set(['native_user_input', 'approval_oversight_decision', 'tool_rejection_reason', 'waiting_user_reply']);

type Turn = { employeeId: string; sessionId: string; startedAt: number; endedAt: number; waitingMs: number };
type Quit = { employeeId: string; sessionId: string; eventId: string; at: number };
type ToolCall = { employeeId: string; sessionId: string; executionId: string; tool: string; action?: string; failed: boolean };
type Entry = { t: number; role?: string; m: Record<string, any>; tool?: string; action?: string; id?: string; isError?: boolean };

export type EvaluationTurn = { turnId: string; startedAt: number; endedAt: number; state: string };
export type EvaluationQuestion = { turnId: string; itemId: string };
type EvaluationCounts = { stoppedForWrongWork: number; questionsAsked: number; questionsInEvaluatedTurns: number; evaluatedTurns: number };
type EvaluationProjection = { storage: FileStorageManager; employeeId: string; sessionId: string };
type EvaluationChunk = { signature: string; entries: Entry[] };
const EVALUATION_PROJECTION_VERSION = 1;

const timeOf = (value: unknown) => {
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
};

async function readTimeline(sessionPath: string): Promise<Entry[]> {
  const dir = path.join(sessionPath, 'timeline');
  const files = (await fs.promises.readdir(dir).catch(() => [] as string[])).filter(name => name.endsWith('.jsonl')).sort();
  const entries: Entry[] = [];
  for (const file of files) {
    const lines = readline.createInterface({ input: fs.createReadStream(path.join(dir, file)), crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line) continue;
      try {
        const entry = JSON.parse(line);
        const t = timeOf(entry?.timestamp);
        if (t !== undefined) entries.push({ t, role: entry.role, m: entry.metadata ?? {},
          ...(entry.role === 'tool' ? { tool: entry.tool_name, id: entry.tool_use_id, isError: entry.is_error === true,
            action: typeof entry.arguments?.action === 'string' ? entry.arguments.action : undefined } : {}) });
      } catch { /* a torn line is skipped */ }
    }
  }
  return entries.sort((left, right) => left.t - right.t);
}

function evaluationEntry(line: string): Entry | undefined {
  let entry;
  try { entry = JSON.parse(line); } catch { return; }
  const t = timeOf(entry?.timestamp);
  if (t === undefined) return;
  const { role, metadata: m = {} } = entry;
  if (!m || (role !== 'assistant' && role !== 'user')) return;
  if (m.source === 'native_user_input' && typeof m.nativeTurnId === 'string' &&
      typeof m.nativeUserInputItemId === 'string') {
    return { t, role, m: { source: m.source, nativeTurnId: m.nativeTurnId, nativeUserInputItemId: m.nativeUserInputItemId } };
  }
  if (role === 'assistant' && m.fromProviderFinalAnswer === true && typeof m.providerTurnId === 'string') {
    return { t, role, m: { fromProviderFinalAnswer: true, providerTurnId: m.providerTurnId,
      nativeTurnId: typeof m.nativeTurnId === 'string' ? m.nativeTurnId : undefined,
      evaluationEndsWithQuestion: m.evaluationEndsWithQuestion === true } };
  }
  if (role === 'user' && m.author?.kind === 'user' && !m.source) {
    return { t, role, m: { author: { kind: 'user' } } };
  }
}

async function evaluationEntries(sessionPath: string, projection: EvaluationProjection): Promise<Entry[]> {
  const { storage, employeeId, sessionId } = projection;
  const scope = { employeeId, sessionId, version: EVALUATION_PROJECTION_VERSION };
  const updatedAt = Date.now();
  const stored = await storage.taskRuntime<string | null>('session.lifecycle.evaluationProjection', scope);
  const previous = stored ? JSON.parse(stored) as Record<string, EvaluationChunk> : {};
  const dir = path.join(sessionPath, 'timeline');
  const files = (await fs.promises.readdir(dir).catch(error => {
    if (error.code === 'ENOENT') return [] as string[];
    throw error;
  })).filter(name => name.endsWith('.jsonl')).sort();
  const current: Array<[string, EvaluationChunk]> = [];
  const stable: Array<[string, EvaluationChunk]> = [];
  for (const file of files) {
    const pathname = path.join(dir, file);
    const stat = await fs.promises.stat(pathname, { bigint: true }).catch(error => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (!stat) continue;
    const signature = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/');
    const cached = previous[file];
    if (cached?.signature === signature) {
      current.push([file, cached]);
      stable.push([file, cached]);
      continue;
    }
    const entries: Entry[] = [];
    if (stat.size > 0n) {
      const input = fs.createReadStream(pathname, { end: Number(stat.size) - 1 });
      for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
        const entry = evaluationEntry(line);
        if (entry) entries.push(entry);
      }
    }
    const after = await fs.promises.stat(pathname, { bigint: true }).catch(error => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    const chunk = { signature, entries };
    current.push([file, chunk]);
    if (after && signature === [after.dev, after.ino, after.size, after.mtimeNs, after.ctimeNs].join('/')) {
      stable.push([file, chunk]);
    }
  }
  if (stable.length !== Object.keys(previous).length || stable.some(([file, chunk]) => previous[file] !== chunk)) {
    await storage.taskRuntime('session.lifecycle.putEvaluationProjection', {
      ...scope, updatedAt, chunks: JSON.stringify(Object.fromEntries(current)),
    });
  }
  return current.flatMap(([, chunk]) => chunk.entries).sort((left, right) => left.t - right.t);
}

export async function readEvaluationHistory(
  sessionPath: string, turns: EvaluationTurn[], liveQuestions: EvaluationQuestion[], explicitStops: number[], since: number,
  projection?: EvaluationProjection,
): Promise<EvaluationCounts> {
  const entries = projection ? await evaluationEntries(sessionPath, projection) : await readTimeline(sessionPath);
  const turnsById = new Map(turns.map(turn => [turn.turnId, turn]));
  const questionKey = (turnId: string, itemId: string) => `${turnId}\u0000${itemId}`;
  const questions = new Map(liveQuestions.filter(question => turnsById.has(question.turnId))
    .map(question => [questionKey(question.turnId, question.itemId), question.turnId] as const));
  const stopped = new Set<string>();
  const finalAt = new Map<string, number>();
  const finalQuestions = new Set<string>();
  const nativeWaits = new Map<string, Set<string>>();
  let turnIndex = 0;
  for (const { t: at, role, m } of entries) {
    if (at < since && !turnsById.has(m.nativeTurnId) && !turnsById.has(m.providerTurnId)) continue;
    if (m.source === 'native_user_input' && typeof m.nativeTurnId === 'string' && typeof m.nativeUserInputItemId === 'string') {
      const key = questionKey(m.nativeTurnId, m.nativeUserInputItemId);
      const waiting = nativeWaits.get(m.nativeTurnId) ?? new Set<string>();
      if (role === 'assistant') {
        questions.set(key, m.nativeTurnId);
        waiting.add(key);
      } else if (role === 'user') waiting.delete(key);
      nativeWaits.set(m.nativeTurnId, waiting);
      continue;
    }
    if (role === 'assistant' && m.fromProviderFinalAnswer === true && typeof m.providerTurnId === 'string') {
      finalAt.set(m.providerTurnId, at);
      if (m.evaluationEndsWithQuestion === true && turnsById.get(m.providerTurnId)?.state === 'completed')
        finalQuestions.add(m.providerTurnId);
      else finalQuestions.delete(m.providerTurnId);
      continue;
    }
    if (role !== 'user' || m.author?.kind !== 'user' || m.source || at < since) continue;
    while (turns[turnIndex + 1] && turns[turnIndex + 1].startedAt < at) turnIndex += 1;
    const turn = turns[turnIndex];
    if (turn && turn.startedAt < at && at < turn.endedAt && !nativeWaits.get(turn.turnId)?.size && !finalAt.has(turn.turnId))
      stopped.add(turn.turnId);
  }
  for (const turn of turns) {
    if (turn.state === 'stopped' && explicitStops.some(at => at >= turn.startedAt && at <= turn.endedAt))
      stopped.add(turn.turnId);
  }
  let questionsInEvaluatedTurns = finalQuestions.size;
  for (const turnId of questions.values()) if (turnsById.has(turnId)) questionsInEvaluatedTurns += 1;
  return { stoppedForWrongWork: stopped.size, questionsAsked: questions.size + finalQuestions.size,
    questionsInEvaluatedTurns, evaluatedTurns: turns.length };
}

function sessionHistory(employeeId: string, sessionId: string, entries: Entry[], since: number) {
  const turns: Turn[] = [], quits: Quit[] = [];
  const tools = new Map<string, ToolCall>();
  for (const entry of entries) {
    const tool = typeof entry.m.resolvedToolId === 'string' ? entry.m.resolvedToolId : entry.tool;
    if (entry.role !== 'tool' || !tool || !entry.id || entry.t < since || NOT_TOOL_CALLS.has(entry.m.source)) continue;
    const call = tools.get(entry.id) ?? { employeeId, sessionId, executionId: entry.id, tool, failed: false };
    call.action ??= entry.action;
    call.failed ||= entry.m.status === 'failed';
    tools.set(entry.id, call);
  }
  let current: (Turn & { active: boolean }) | undefined;
  let last = 0, waitingFrom: number | undefined;
  const close = () => { if (current?.active && current.startedAt >= since) turns.push(current); };
  for (const { t: at, role, m } of entries) {
    const source = typeof m.source === 'string' ? m.source : undefined;
    if (role === 'user' && !IN_TURN_REPLIES.has(source ?? '')) {
      // The open-todos reminder right after a real model turn means that turn ended early.
      // A reminder that retries a failed turn is a system failure, not the model stopping.
      if (source === 'pending_todo_automation' && Array.isArray(m.unresolvedTodoIds) && m.unresolvedTodoIds.length &&
          !m.retryAttempt && current?.active && current.startedAt >= since)
        quits.push({ employeeId, sessionId, eventId: String(m.clientMessageId || `${sessionId}:${at}`), at });
      close();
      current = { employeeId, sessionId, startedAt: at, endedAt: at, waitingMs: 0, active: false };
      last = at; waitingFrom = undefined;
      continue;
    }
    if (!current) continue;
    let end = at;
    if (role === 'user') {
      current.waitingMs += Math.max(0, at - (waitingFrom ?? last));
      waitingFrom = undefined;
    } else if (role === 'assistant' && source === 'native_user_input') {
      waitingFrom = at;
    } else if (at - last > IDLE_GAP_MS) {
      current.waitingMs += at - last;
    }
    if (role === 'tool') {
      const done = timeOf(m.completedAt);
      if (done !== undefined && done > at) {
        if (m.requiresApproval && ['approved', 'rejected', 'pending'].includes(m.approvalStatus))
          current.waitingMs += Math.min(done - at, 86_400_000);
        end = done;
      }
    }
    if (role === 'assistant' || role === 'tool') current.active = true;
    current.endedAt = Math.max(current.endedAt, end);
    last = Math.max(last, end);
  }
  close();
  return { turns, quits, tools: [...tools.values()] };
}

const yieldToApp = () => new Promise<void>(resolve => setImmediate(resolve));

async function runBackfill(storage: FileStorageManager) {
  const status = await storage.taskRuntime<{ done: boolean }>('session.lifecycle.benchmarkBackfill', { version: BACKFILL_VERSION });
  if (status.done) return;
  const since = Date.now() - BACKFILL_DAYS * 86_400_000;
  const agentsDir = path.join(storage.userDataPath, 'agents');
  const sessions: Array<{ employeeId: string; sessionId: string; sessionPath: string }> = [];
  for (const employeeId of await fs.promises.readdir(agentsDir).catch(() => [] as string[])) {
    const sessionsDir = path.join(agentsDir, employeeId, 'sessions');
    for (const sessionId of await fs.promises.readdir(sessionsDir).catch(() => [] as string[])) {
      const sessionPath = path.join(sessionsDir, sessionId);
      const stat = await fs.promises.stat(sessionPath).catch(() => undefined);
      if (stat?.isDirectory() && stat.mtimeMs >= since) sessions.push({ employeeId, sessionId, sessionPath });
    }
  }
  let turns: Turn[] = [], quits: Quit[] = [], tools: ToolCall[] = [];
  const flush = async (final: boolean) => {
    await storage.taskRuntime('session.lifecycle.benchmarkBackfill', { version: BACKFILL_VERSION, turns, quits, tools, final });
    turns = []; quits = []; tools = [];
  };
  for (let index = 0; index < sessions.length; index += 1) {
    const { employeeId, sessionId, sessionPath } = sessions[index];
    const history = sessionHistory(employeeId, sessionId, await readTimeline(sessionPath), since);
    turns.push(...history.turns); quits.push(...history.quits); tools.push(...history.tools);
    if ((index + 1) % BATCH_SESSIONS === 0) await flush(false);
    await yieldToApp();
  }
  await flush(true);
}

let running: Promise<void> | undefined;
let finished = false;

/** Starts the one-time history fill if this profile has not finished it; reports whether it is still running. */
export function ensureBenchmarkHistory(storage: FileStorageManager): 'running' | 'done' {
  running ??= runBackfill(storage).then(() => { finished = true; }, error => {
    console.warn('[ModelBenchmarks] History backfill did not finish; it retries on the next read', error);
    running = undefined;
  });
  return finished ? 'done' : 'running';
}
