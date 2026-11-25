import * as fs from 'fs';
import * as path from 'path';
import { createHash, randomUUID } from 'crypto';
import {
  appendSessionTimelineEntry,
  readLatestSessionUserSequence,
} from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import { readCodexTurnFailure } from '@aglit-ai/runtime-api/node/conversations/codex-failure-state';
import type { PendingUserMessageService } from './pending-user-message-service';
import type { FollowUpDispatcher } from './follow-up-dispatcher';
import { TODO_AUTOMATION_SOURCE, queuePendingTodoFollowUp } from './pending-todo-follow-up';

export const TRANSIENT_RETRY_SOURCE_DETAIL = 'transient_failure_retry';
// The first retries start within seconds: a turn used to sit 30 seconds, then 2 minutes,
// after one temporary model error. Still about 30 minutes in all, so a real provider
// outage clears before the task is declared stuck. Jitter keeps a fleet-wide outage
// from retrying in lockstep.
const RETRY_BACKOFF_MS = [5_000, 20_000, 60_000, 3 * 60_000, 8 * 60_000, 18 * 60_000];
const FAILURE_MAX_AGE_MS = 5 * 60_000;
const RETRY_FILE = 'transient-turn-retry.json';

type RetryState = { lastRetrySequence: number; attempts: number };

const timerState = globalThis as typeof globalThis & {
  __aglitFailedTurnRetryTimers?: Map<string, ReturnType<typeof setTimeout>>;
};
const retryTimers = timerState.__aglitFailedTurnRetryTimers ??= new Map();
// Each failure is handled once, even when a later idle exit of the same owner arrives.
const handledFailures = new Map<string, number>();

function readRetryState(sessionPath: string): RetryState | null {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(sessionPath, RETRY_FILE), 'utf8'));
    return Number.isSafeInteger(value?.lastRetrySequence) && Number.isSafeInteger(value?.attempts)
      ? { lastRetrySequence: value.lastRetrySequence, attempts: value.attempts } : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function saveRetryState(sessionPath: string, value: RetryState): void {
  const file = path.join(sessionPath, RETRY_FILE);
  const temporary = `${file}.${randomUUID()}`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

/** A retry continues the same input; any newer real input starts a fresh budget. */
function retriesUsed(sessionPath: string): number {
  const latest = readLatestSessionUserSequence(sessionPath);
  const state = readRetryState(sessionPath);
  return latest !== null && state?.lastRetrySequence === latest ? state.attempts : 0;
}

type RecoveryOptions = {
  employeeId: string;
  sessionId: string;
  sessionPath: string;
  mailbox: Pick<PendingUserMessageService, 'queue' | 'hasPending'>;
  dispatcher: () => Promise<Pick<FollowUpDispatcher, 'prepare' | 'ready' | 'dispatch' | 'forget'>>;
  /** Stop, pause, approval, input and ownership checks; re-read immediately before queueing. */
  canContinue: () => Promise<boolean>;
  emit: (event: Record<string, unknown>) => void;
  readBlocker?: () => Promise<string | null | undefined>;
  escalate?: Parameters<typeof queuePendingTodoFollowUp>[0]['escalate'];
};

/**
 * Called after a native turn failed and its owner was released. A transient model or
 * provider failure is retried on the same conversation with backoff; any other failure,
 * or one that outlasts the retries, gets the rate-limited pending-todo hint instead.
 */
export function recoverFailedTurn(options: RecoveryOptions): 'retry' | 'hint' | null {
  const { sessionId, sessionPath } = options;
  if (retryTimers.has(sessionId)) return 'retry';
  const failure = readCodexTurnFailure(sessionPath, FAILURE_MAX_AGE_MS);
  if (!failure || handledFailures.get(sessionId) === failure.at) return null;
  handledFailures.set(sessionId, failure.at);
  if (handledFailures.size > 512) handledFailures.delete(handledFailures.keys().next().value!);
  const attempts = failure.transient ? retriesUsed(sessionPath) : 0;
  if (failure.transient && attempts < RETRY_BACKOFF_MS.length) {
    const scheduledSequence = readLatestSessionUserSequence(sessionPath);
    const delay = Math.round(RETRY_BACKOFF_MS[attempts] * (0.8 + Math.random() * 0.4));
    console.warn(`[FailedTurnRecovery] ${sessionId}: transient failure, retry ${attempts + 1}/${RETRY_BACKOFF_MS.length} in ${Math.round(delay / 1000)}s: ${failure.message}`);
    const timer = setTimeout(() => {
      retryTimers.delete(sessionId);
      void queueTransientRetry(options, failure.at, failure.message, attempts + 1, scheduledSequence).catch(error =>
        console.warn('[FailedTurnRecovery] Retry was not queued', error));
    }, delay);
    timer.unref?.();
    retryTimers.set(sessionId, timer);
    return 'retry';
  }
  const reason = failure.transient
    ? `${failure.message}; ${RETRY_BACKOFF_MS.length} automatic retries also failed`
    : failure.message;
  void (async () => queuePendingTodoFollowUp({
    employeeId: options.employeeId, sessionId, sessionPath,
    mailbox: options.mailbox, dispatcher: await options.dispatcher(),
    canContinue: options.canContinue, emit: options.emit,
    readBlocker: options.readBlocker, escalate: options.escalate, failure: reason,
  }))().catch(error => console.warn('[FailedTurnRecovery] Hint was not queued', error));
  return 'hint';
}

async function queueTransientRetry(
  options: RecoveryOptions, failedAt: number, message: string, attempt: number, scheduledSequence: number | null
) {
  const { employeeId, sessionId, sessionPath, mailbox } = options;
  // Any newer input (the user, a hint) or a completed turn supersedes this retry.
  const unchanged = () => readLatestSessionUserSequence(sessionPath) === scheduledSequence &&
    readCodexTurnFailure(sessionPath, Number.MAX_SAFE_INTEGER)?.at === failedAt;
  if (scheduledSequence === null || !unchanged() || mailbox.hasPending(sessionId) ||
      !(await options.canContinue())) return;
  const latestInputSequence = scheduledSequence;
  const content =
    `Hint: Your last turn failed with a temporary model error (${message.replace(/\s+/g, ' ').slice(0, 240)}). ` +
    `This is automatic retry ${attempt} of ${RETRY_BACKOFF_MS.length}. Continue the task from where it stopped; ` +
    'do not repeat steps that already finished.';
  const messageId = 'transient-retry:' + createHash('sha256')
    .update(JSON.stringify([employeeId, sessionId, latestInputSequence, failedAt, attempt])).digest('hex');
  const dispatcher = await options.dispatcher();
  const record = await dispatcher.prepare({ employeeId, sessionId, sessionPath, messageId, userInitiated: false });
  if (mailbox.hasPending(sessionId) || !(await options.canContinue()) || !unchanged()) {
    await dispatcher.forget(record);
    return;
  }
  const metadata = {
    source: TODO_AUTOMATION_SOURCE,
    sourceDetail: TRANSIENT_RETRY_SOURCE_DETAIL,
    clientMessageId: messageId,
    retryAttempt: attempt,
  };
  mailbox.queue(sessionId, content, {
    source: TODO_AUTOMATION_SOURCE, displayMessage: content, idempotencyKey: messageId,
  });
  const timestamp = new Date().toISOString();
  const entry = appendSessionTimelineEntry(sessionPath, { role: 'user', content, timestamp, metadata });
  saveRetryState(sessionPath, { lastRetrySequence: entry.sequence, attempts: attempt });
  options.emit({ type: 'message_added', message: { role: 'user', content, timestamp, metadata } });
  await dispatcher.ready(record);
  await dispatcher.dispatch(record).catch(error => {
    console.warn('[FailedTurnRecovery] Retry remains durably queued', error);
    return false;
  });
}
