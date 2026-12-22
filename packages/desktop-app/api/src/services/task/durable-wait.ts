import * as fs from 'fs';
import * as path from 'path';
import { createHash, randomUUID } from 'crypto';
import { execFile } from 'child_process';
import { container } from 'tsyringe';
import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import {
  appendSessionTimelineEntry,
  getSessionTimelineDir,
  readLatestSessionUserSequence,
  readRecentSessionTimelineEntries,
  subscribeToPersistedSessionTimelineChanges,
} from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import { invalidateSessionDirectory } from '@aglit-ai/runtime-api/node/conversations/session-config-cache';
import { PathManager } from '../../utils/path-manager';
import { isInternalQueuedMessageSource } from '../chat/hidden-user-message-projection';

/**
 * Durable `p1_system action="wait" until=…`. The wait is a paused durable run whose
 * waitCondition has this type; TaskExecutionService resumes the run when it is met or expired.
 * All state stays on this device: the run, the task and the session folder.
 */
export const DURABLE_WAIT_CONDITION_TYPE = 'wait_until';
const DEFAULT_DEADLINE_HOURS = 24;
const MAX_DEADLINE_HOURS = 7 * 24;
const URL_CONFIRM_MS = 30_000;
const URL_CHECK_INTERVAL_MS = 30_000;
const RELEASE_CHECK_INTERVAL_MS = 60_000;
const DEFAULT_STALL_MINUTES = 90;
const MAX_RELEASE_RUNS = 20;
const MAX_CONTAINMENT_CACHE = 256;
const HISTORY_FILE = 'durable-wait-history.json';
const MAX_HISTORY = 50;

export type DurableWaitUntil = {
  type: 'url_ok' | 'release_landed' | 'user_reply' | 'time';
  label?: string;
  url?: string;
  expect_status?: number;
  expect_text?: string;
  package?: string;
  commit?: string;
  stall_minutes?: number;
  question?: string;
  at?: string;
};

export type DurableWaitCondition = {
  type: typeof DURABLE_WAIT_CONDITION_TYPE;
  until: DurableWaitUntil;
  label: string;
  fingerprint: string;
  started_at: number;
  deadline_at: number;
  employee_id: string;
  session_id: string;
  user_sequence: number;
};

type DurableWaitOutcome = 'met' | 'deadline' | 'failed' | 'stalled';

type HistoryEntry = {
  fingerprint: string;
  label: string;
  startedAt: number;
  endedAt?: number;
  outcome?: DurableWaitOutcome;
  detail?: string;
  openTodoIds: string[];
};

const text = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;

function allowedWaitUrl(raw: string): URL | null {
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const tailnetIp = /^100\.(\d+)\.\d+\.\d+$/.exec(host);
  const allowed = host === 'localhost' || host === '127.0.0.1' || host === '::1' ||
    host.endsWith('.localhost') || host.endsWith('.ts.net') ||
    (tailnetIp !== null && Number(tailnetIp[1]) >= 64 && Number(tailnetIp[1]) <= 127) ||
    host === 'aglit.ai' || host.endsWith('.aglit.ai');
  return allowed ? url : null;
}

/** Validate the tool's `until` input. Returns a normalised condition body or an error. */
export function parseDurableWaitUntil(input: unknown): { until: DurableWaitUntil; label: string } | { error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'until must be an object.' };
  const raw = input as Record<string, unknown>;
  const type = raw.type;
  const label = text(raw.label, 120);
  if (type === 'url_ok') {
    const url = text(raw.url, 2000);
    if (!url || !allowedWaitUrl(url))
      return { error: 'until.url must be http(s) on loopback, *.localhost, the tailnet (*.ts.net, 100.64.0.0/10) or *.aglit.ai.' };
    const expectStatus = raw.expect_status === undefined ? undefined : Number(raw.expect_status);
    if (expectStatus !== undefined && !(Number.isInteger(expectStatus) && expectStatus >= 100 && expectStatus <= 599))
      return { error: 'until.expect_status must be an HTTP status code.' };
    const until: DurableWaitUntil = { type, url, ...(expectStatus ? { expect_status: expectStatus } : {}),
      ...(text(raw.expect_text, 200) ? { expect_text: text(raw.expect_text, 200) } : {}) };
    return { until, label: label ?? `${new URL(url).host} responds${until.expect_text ? ` with "${until.expect_text}"` : ''}` };
  }
  if (type === 'release_landed') {
    const pkg = text(raw.package, 200);
    const commit = text(raw.commit, 40)?.toLowerCase();
    if (!pkg || !commit || !/^[0-9a-f]{7,40}$/.test(commit))
      return { error: 'release_landed needs package and a 7-40 character hex commit.' };
    const stallMinutes = raw.stall_minutes === undefined ? DEFAULT_STALL_MINUTES : raw.stall_minutes;
    if (typeof stallMinutes !== 'number' || !Number.isInteger(stallMinutes) || stallMinutes < 15 || stallMinutes > 720)
      return { error: 'until.stall_minutes must be an integer between 15 and 720.' };
    return { until: { type, package: pkg, commit, stall_minutes: stallMinutes }, label: label ?? `${pkg} lands ${commit.slice(0, 10)}` };
  }
  if (type === 'user_reply') {
    const question = text(raw.question, 500);
    if (!question) return { error: 'user_reply needs the one concrete question you asked.' };
    return { until: { type, question }, label: label ?? `your reply: ${question}` };
  }
  if (type === 'time') {
    const at = text(raw.at, 60);
    const when = at ? Date.parse(at) : NaN;
    if (!Number.isFinite(when)) return { error: 'time needs an ISO 8601 `at`.' };
    return { until: { type, at: new Date(when).toISOString() }, label: label ?? `until ${new Date(when).toISOString()}` };
  }
  return { error: 'until.type must be url_ok, release_landed, user_reply or time.' };
}

export function durableWaitDeadlineMs(hours: unknown, now = Date.now()): number {
  const value = hours === undefined ? DEFAULT_DEADLINE_HOURS : Number(hours);
  const clamped = Number.isFinite(value) ? Math.min(MAX_DEADLINE_HOURS, Math.max(0.1, value)) : DEFAULT_DEADLINE_HOURS;
  return now + Math.round(clamped * 3600_000);
}

const fingerprintOf = (until: DurableWaitUntil) => {
  const { label: _label, ...semantic } = until;
  if (semantic.stall_minutes === DEFAULT_STALL_MINUTES) delete semantic.stall_minutes;
  return createHash('sha256').update(JSON.stringify(semantic)).digest('hex').slice(0, 16);
};

function readHistory(sessionPath: string): HistoryEntry[] {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(sessionPath, HISTORY_FILE), 'utf8'));
    return Array.isArray(value) ? value.filter(entry => entry && typeof entry.fingerprint === 'string') : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function writeHistory(sessionPath: string, entries: HistoryEntry[]): void {
  const file = path.join(sessionPath, HISTORY_FILE);
  const temporary = `${file}.${randomUUID()}`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(entries.slice(-MAX_HISTORY)), { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function openTodoIds(sessionPath: string): string[] {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(sessionPath, 'todo-list.json'), 'utf8'));
    return (Array.isArray(list.items) ? list.items : [])
      .filter((item: any) => item?.type === 'todo' && ['pending', 'in_progress', 'processing'].includes(item.status))
      .map((item: any) => String(item.id)).sort();
  } catch {
    return [];
  }
}

/**
 * Prepare a durable wait. Refuses a wait that already ended (except a stall) on the same
 * condition with no todo progress since: that is the "escalate once" point.
 */
export function prepareDurableWait(input: {
  employeeId: string;
  sessionId: string;
  sessionPath: string;
  until: DurableWaitUntil;
  label: string;
  deadlineHours?: unknown;
}): { condition: DurableWaitCondition } | { refused: string } {
  const fingerprint = fingerprintOf(input.until);
  const todos = openTodoIds(input.sessionPath);
  const previous = readHistory(input.sessionPath).filter(entry => entry.fingerprint === fingerprint && entry.endedAt);
  const repeated = previous.some(entry => entry.outcome !== 'stalled' && (entry.outcome === 'deadline' ||
    JSON.stringify(entry.openTodoIds) === JSON.stringify(todos)));
  if (repeated)
    return {
      refused:
        `You already waited on "${input.label}" and nothing moved. Do not wait on it again. ` +
        'Do the next step another way. If only the user can unblock it, call request_user_input once, ' +
        'with every user-only step batched into one concrete ask.',
    };
  const now = Date.now();
  return {
    condition: {
      type: DURABLE_WAIT_CONDITION_TYPE,
      until: input.until,
      label: input.label,
      fingerprint,
      started_at: now,
      deadline_at: durableWaitDeadlineMs(input.deadlineHours, now),
      employee_id: input.employeeId,
      session_id: input.sessionId,
      user_sequence: readLatestSessionUserSequence(input.sessionPath) ?? 0,
    },
  };
}

export function recordDurableWaitStarted(sessionPath: string, condition: DurableWaitCondition): void {
  writeHistory(sessionPath, [...readHistory(sessionPath), {
    fingerprint: condition.fingerprint, label: condition.label,
    startedAt: condition.started_at, openTodoIds: openTodoIds(sessionPath),
  }]);
}

export function isDurableWaitCondition(value: unknown): value is DurableWaitCondition {
  const condition = value as Partial<DurableWaitCondition> | null;
  return Boolean(condition && condition.type === DURABLE_WAIT_CONDITION_TYPE && condition.until &&
    typeof condition.label === 'string' && Number.isFinite(condition.started_at) &&
    Number.isFinite(condition.deadline_at) && typeof condition.employee_id === 'string' &&
    typeof condition.session_id === 'string');
}

const sessionPathFor = (condition: DurableWaitCondition) =>
  employeeStoragePath(PathManager.getUserDataPath(), condition.employee_id, 'sessions', condition.session_id);

// Per-run probe state; a restart only costs one extra confirmation interval.
const probeState = new Map<string, { checkedAt: number; firstPassAt?: number }>();

async function urlPasses(until: DurableWaitUntil): Promise<boolean> {
  const url = until.url ? allowedWaitUrl(until.url) : null;
  if (!url) return false;
  try {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    const statusOk = until.expect_status ? response.status === until.expect_status
      : response.status >= 200 && response.status < 400;
    if (!statusOk) return false;
    if (!until.expect_text) return true;
    return (await response.text()).slice(0, 65_536).includes(until.expect_text);
  } catch {
    return false;
  }
}

const containmentCache = new Map<string, boolean>();
const pipelineIdIsSafe = (value: unknown): value is string =>
  typeof value === 'string' && /^[\w-]+$/.test(value);
const sourceHead = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[0-9a-f]{40}$/i.test(value) ? value.toLowerCase() : undefined;

async function containsCommit(root: string, repositoryId: unknown, commit: string, source: unknown): Promise<boolean> {
  const head = sourceHead(source);
  if (!head) return false;
  if (head.startsWith(commit)) return true;
  if (!pipelineIdIsSafe(repositoryId)) return false;
  const gitDir = path.join(root, 'repositories', `${repositoryId}.git`);
  const key = JSON.stringify([gitDir, commit, head]);
  const cached = containmentCache.get(key);
  if (cached !== undefined) return cached;
  if (!fs.existsSync(gitDir)) return false;
  return new Promise<boolean>(resolve => {
    execFile('git', ['--git-dir', gitDir, 'merge-base', '--is-ancestor', commit, head],
      { timeout: 10_000, windowsHide: true }, error => {
        if (!error || error.code === 1) {
          if (containmentCache.size >= MAX_CONTAINMENT_CACHE) {
            const oldestKey = containmentCache.keys().next().value;
            if (oldestKey !== undefined) containmentCache.delete(oldestKey);
          }
          containmentCache.set(key, !error);
        }
        resolve(!error);
      });
  });
}

type ReleaseAttempt = {
  startedAt?: string | number;
  completedAt?: string | number;
  lastRemoteObservationAt?: string | number;
  completionBroadcastedAt?: string | number;
};
type ReleaseRun = {
  id: string;
  sourceCommit: string;
  status: string;
  startedAt?: string | number;
  createdAt?: string | number;
  commands?: Array<{ id?: string; key?: string; status?: string; attempts?: ReleaseAttempt[] }>;
};
const unsuccessfulStatuses = new Set(['failed', 'cancelled', 'interrupted']);
const eventTime = (value: string | number | undefined): number => {
  const time = typeof value === 'number' ? value : Date.parse(value ?? '');
  return Number.isFinite(time) ? time : 0;
};

async function releaseLanded(condition: DurableWaitCondition, now: number): Promise<DurableWaitResult | undefined> {
  const { until } = condition;
  const root = path.join(PathManager.getUserDataPath(), 'pipelines');
  const stallMinutes = until.stall_minutes ?? DEFAULT_STALL_MINUTES;
  // A missing local receipt is not a successful release. Wake the owner at
  // the requested stall interval even when no run ever matched this wait.
  const missingReceipt = (detail: string): DurableWaitResult | undefined =>
    now - condition.started_at >= stallMinutes * 60_000
      ? { met: true, outcome: 'stalled', detail }
      : undefined;
  let state: any;
  try { state = JSON.parse(await fs.promises.readFile(path.join(root, 'state.json'), 'utf8')); }
  catch { return missingReceipt('This computer could not read its Pipeline catalog.'); }
  const commit = until.commit!.toLowerCase();
  type Candidate = { run: ReleaseRun; admittedAt: number };
  let newest: Candidate | undefined, active: Candidate | undefined;
  const queuedSources: Array<{ repositoryId: unknown; source: unknown }> = [];
  for (const [pipelineId, pipeline] of Object.entries(state?.pipelines ?? {}) as [string, any][]) {
    if (pipeline?.packageName !== until.package && pipeline?.name !== until.package) continue;
    queuedSources.push({ repositoryId: pipeline.repositoryId, source: pipeline.pendingSourceCommit });
    const runIds = new Set([
      ...(Array.isArray(pipeline.runIds) ? pipeline.runIds.slice(-MAX_RELEASE_RUNS) : []),
      pipeline.activeRunId,
    ].filter(pipelineIdIsSafe));
    let hasRunRecords = false;
    if (pipelineIdIsSafe(pipelineId)) for (const runId of runIds) {
      let run: ReleaseRun;
      try {
        const record = JSON.parse(await fs.promises.readFile(path.join(root, 'runs', pipelineId, `${runId}.json`), 'utf8'));
        if (!sourceHead(record?.sourceCommit) || typeof record?.status !== 'string') continue;
        run = { ...record, id: runId };
      } catch { continue; }
      hasRunRecords = true;
      if (!await containsCommit(root, pipeline.repositoryId, commit, run.sourceCommit)) continue;
      if (run.status === 'succeeded') return { met: true, outcome: 'met' };
      if (pipeline.configurationError) continue;
      const admittedAt = eventTime(run.createdAt) || eventTime(run.startedAt);
      if (!newest || admittedAt > newest.admittedAt) {
        newest = { run, admittedAt };
      }
      // An admitted retry on another matching Pipeline still owns this wait.
      if (runId === pipeline.activeRunId && !unsuccessfulStatuses.has(run.status) &&
          run.status !== 'superseded' && (!active || admittedAt > active.admittedAt)) {
        active = { run, admittedAt };
      }
    }
    if (!hasRunRecords && pipeline.status === 'succeeded' &&
        await containsCommit(root, pipeline.repositoryId, commit, pipeline.sourceCommit)) {
      return { met: true, outcome: 'met' };
    }
  }
  if (!newest) return missingReceipt(queuedSources.length
    ? 'No local run confirmed this commit. Check the source and the Pipeline owner.'
    : 'No local Pipeline matches this package. Check the controller and use the Pipeline name, not a platform or step.');
  const { run } = active ?? newest;
  if (run.status === 'superseded')
    return missingReceipt('The matching run was superseded. Check the replacement run on the Pipeline owner.');
  const commands = run.commands ?? [];
  const runLabel = `Pipeline run ${run.id.slice(0, 8)}`;
  if (unsuccessfulStatuses.has(run.status)) {
    let queuedRetry = false;
    for (const pending of queuedSources) {
      if (await containsCommit(root, pending.repositoryId, commit, pending.source)) { queuedRetry = true; break; }
    }
    if (!queuedRetry) {
      const failedIds = commands.filter(command => unsuccessfulStatuses.has(command.status ?? ''))
        .map(command => command.key ?? command.id).filter(Boolean);
      return { met: true, outcome: 'failed', detail: `${runLabel} ${run.status}. ` +
        (failedIds.length ? `Affected command IDs: ${failedIds.join(', ')}.` : 'No failed command ID was recorded.') };
    }
    // A queued retry suppresses terminal failure, not the bounded stall notification.
  }
  let latest = Math.max(condition.started_at, eventTime(run.startedAt), eventTime(run.createdAt));
  for (const command of commands) {
    for (const attempt of command.attempts ?? []) {
      latest = Math.max(latest, eventTime(attempt.startedAt), eventTime(attempt.completedAt),
        eventTime(attempt.lastRemoteObservationAt), eventTime(attempt.completionBroadcastedAt));
    }
  }
  if (now - latest >= stallMinutes * 60_000) {
    return { met: true, outcome: 'stalled', detail: `${runLabel} had no recorded event for ${stallMinutes} minutes during this wait.` };
  }
}

function userReplied(condition: DurableWaitCondition): boolean {
  const sessionPath = sessionPathFor(condition);
  // Avoid scanning entries if no user message has been committed since the wait started.
  const latest = readLatestSessionUserSequence(sessionPath) ?? 0;
  if (latest <= condition.user_sequence) return false;
  // Sequences span all roles, so this many newest user entries covers everything since the wait.
  const recent = readRecentSessionTimelineEntries(sessionPath, {
    limit: Math.min(50, latest - condition.user_sequence), newestFirst: true, roles: ['user'],
    predicate: entry => entry.role === 'user',
  });
  return recent.some(entry => {
    const source = (entry as { metadata?: { source?: unknown } }).metadata?.source;
    // Legacy manifests have no user sequence (0), so the wait's start time also bounds it.
    return entry.sequence > condition.user_sequence && Date.parse(String(entry.timestamp)) >= condition.started_at &&
      source !== 'pending_todo_automation' &&
      !isInternalQueuedMessageSource(source);
  });
}

export type DurableWaitResult = { met: boolean; outcome?: DurableWaitOutcome; detail?: string };

type UserReplyWatch = {
  key: string;
  timelinePath: string;
  dirty: boolean;
  result: DurableWaitResult;
  close: () => void;
};

export class DurableUserReplyWatches {
  private readonly watches = new Map<string, UserReplyWatch>();

  constructor(private readonly requestPass: () => void) {}

  reconcile(runs: ReadonlyArray<{ id: string; waitCondition?: unknown }>): void {
    const retained = new Set<string>();
    for (const { id, waitCondition: condition } of runs) {
      if (!isDurableWaitCondition(condition) || condition.until.type !== 'user_reply') continue;
      retained.add(id);
      const sessionPath = sessionPathFor(condition);
      const key = JSON.stringify([sessionPath, condition.started_at, condition.deadline_at, condition.user_sequence]);
      const existing = this.watches.get(id);
      if (existing?.key === key) continue;
      existing?.close();
      const timer = setTimeout(this.requestPass, Math.min(2_147_483_647, Math.max(0, condition.deadline_at - Date.now())));
      timer.unref();
      const watch: UserReplyWatch = {
        key,
        timelinePath: getSessionTimelineDir(sessionPath),
        dirty: true,
        result: { met: false },
        close: () => { clearTimeout(timer); unsubscribe(); },
      };
      const unsubscribe = subscribeToPersistedSessionTimelineChanges(sessionPath, () => {
        watch.dirty = true;
        this.requestPass();
      });
      this.watches.set(id, watch);
    }
    for (const [id, watch] of this.watches) {
      if (retained.has(id)) continue;
      watch.close();
      this.watches.delete(id);
    }
  }

  async evaluate(condition: DurableWaitCondition, runId: string): Promise<DurableWaitResult> {
    const watch = this.watches.get(runId);
    if (!watch) return { met: false };
    if (!watch.dirty && (watch.result.met || Date.now() < condition.deadline_at)) return watch.result;
    watch.dirty = false;
    invalidateSessionDirectory(watch.timelinePath);
    watch.result = await evaluateDurableWait(condition, runId);
    return watch.result;
  }

  close(): void {
    for (const watch of this.watches.values()) watch.close();
    this.watches.clear();
  }
}

/** One sweep check. Network and git probes are rate-limited per run. */
export async function evaluateDurableWait(condition: DurableWaitCondition, runId: string): Promise<DurableWaitResult> {
  const now = Date.now();
  const { until } = condition;
  let met = false;
  // A failing probe never blocks the deadline: it only counts as "not yet".
  try {
  if (until.type === 'time') met = now >= Date.parse(until.at ?? '');
  else if (until.type === 'user_reply') met = userReplied(condition);
  else {
    const probe = probeState.get(runId) ?? { checkedAt: 0 };
    const interval = until.type === 'url_ok' ? URL_CHECK_INTERVAL_MS : RELEASE_CHECK_INTERVAL_MS;
    if (now - probe.checkedAt >= interval) {
      probe.checkedAt = now;
      if (until.type === 'url_ok') {
        // Two passing checks at least 30 s apart, so a flapping service doesn't wake the task.
        if (await urlPasses(until)) {
          probe.firstPassAt ??= now;
          met = now - probe.firstPassAt >= URL_CONFIRM_MS;
        } else probe.firstPassAt = undefined;
      } else {
        const release = await releaseLanded(condition, now);
        if (release) { probeState.delete(runId); return release; }
      }
      probeState.set(runId, probe);
    }
  }
  } catch (error) {
    console.warn(`[DurableWait] ${condition.label}: check failed`, error);
    met = false;
  }
  if (met) { probeState.delete(runId); return { met: true, outcome: 'met' }; }
  if (now >= condition.deadline_at) { probeState.delete(runId); return { met: true, outcome: 'deadline' }; }
  return { met: false };
}

/**
 * Called once a wait is met or expired, before the run resumes. Records the outcome and
 * queues one wake message for the resumed turn. Idempotent per wait.
 */
export async function recordDurableWaitWake(condition: DurableWaitCondition, result: DurableWaitResult): Promise<void> {
  const sessionPath = sessionPathFor(condition);
  const history = readHistory(sessionPath);
  const entry = history.find(item => item.fingerprint === condition.fingerprint && item.startedAt === condition.started_at);
  if (entry?.endedAt) return;
  const outcome = result.outcome ?? 'met';
  const detail = result.detail;
  if (entry) { entry.endedAt = Date.now(); entry.outcome = outcome; entry.detail = detail; }
  else history.push({ fingerprint: condition.fingerprint, label: condition.label, startedAt: condition.started_at,
    endedAt: Date.now(), outcome, detail, openTodoIds: openTodoIds(sessionPath) });
  writeHistory(sessionPath, history);
  const content = outcome === 'met'
    ? `Hint: Woke from your wait: ${condition.label} is now true. Continue with the next open todo.`
    : outcome === 'failed'
    ? `Hint: Your release wait on "${condition.label}" failed. ${detail ?? ''} Read the step's log, fix it, and wait on the new commit.`
    : outcome === 'stalled'
    ? `Hint: Your release wait on "${condition.label}" may be stalled. ${detail ?? ''} ` +
      'Check the owning device before acting. If it is healthy, wait again.'
    : `Hint: Your wait on "${condition.label}" passed its deadline without the condition being met. ` +
      'Do not wait on it again. Do the next step another way. If only the user can unblock it, call ' +
      'request_user_input once, with every user-only step batched into one concrete ask.';
  const messageId = `durable-wait:${condition.session_id}:${condition.started_at}`;
  const metadata = { source: 'pending_todo_automation', sourceDetail: 'durable_wait_wake', clientMessageId: messageId,
    waitOutcome: outcome, ...(detail ? { waitDetail: detail } : {}) };
  // Deferred import keeps the task scheduler free of chat-module load cycles.
  const { PendingUserMessageService } = await import('../chat/pending-user-message-service');
  container.resolve(PendingUserMessageService).queue(condition.session_id, content, {
    source: 'pending_todo_automation', displayMessage: content, idempotencyKey: messageId,
  });
  appendSessionTimelineEntry(sessionPath, { role: 'user', content, timestamp: new Date().toISOString(), metadata });
}
