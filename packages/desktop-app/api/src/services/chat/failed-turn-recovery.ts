import * as fs from 'fs';
import * as path from 'path';
import { createHash, randomUUID } from 'crypto';
import {
  appendSessionTimelineEntry,
  readLatestSessionUserSequence,
  readRecentSessionTimelineEntries,
} from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import { readCodexTurnFailure, recordCodexFailureEvent } from '@aglit-ai/runtime-api/node/conversations/codex-failure-state';
import type { PendingUserMessageService } from './pending-user-message-service';
import type { FollowUpDispatcher, FollowUpIntent } from './follow-up-dispatcher';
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
export function planFailedTurnRecovery(transient: boolean, latest: number | null, state: RetryState | null) {
  const attempts = latest !== null && state?.lastRetrySequence === latest ? state.attempts : 0;
  // A todo reminder appends a new user sequence and would restart the retry budget.
  // Leave the failure visible and wait for new input after the last failed retry.
  if (attempts >= RETRY_BACKOFF_MS.length) return { action: 'exhausted', attempts } as const;
  return { action: transient ? 'retry' : 'hint', attempts } as const;
}

type RecoveryOptions = {
  employeeId: string;
  sessionId: string;
  sessionPath: string;
  unexpectedExit?: { since: number; reason: string };
  mailbox: Pick<PendingUserMessageService, 'queue' | 'hasPending'>;
  dispatcher: () => Promise<Pick<FollowUpDispatcher, 'prepare' | 'ready' | 'dispatch' | 'forget'>>;
  /** Stop, pause, approval, input and ownership checks; re-read immediately before queueing. */
  canContinue: () => Promise<boolean>;
  emit: (event: Record<string, unknown>) => void;
  readTaskContext: Parameters<typeof queuePendingTodoFollowUp>[0]['readTaskContext'];
  escalate?: Parameters<typeof queuePendingTodoFollowUp>[0]['escalate'];
};

/**
 * Called after a native turn failed and its owner was released. A transient model or
 * provider failure gets bounded retries on the same conversation. Other failures
 * can still trigger a pending-todo reminder while the retry budget is open.
 */
export function recoverFailedTurn(options: RecoveryOptions): 'retry' | 'hint' | null {
  const { sessionId, sessionPath, unexpectedExit } = options;
  let failure = readCodexTurnFailure(sessionPath, unexpectedExit ? Number.MAX_SAFE_INTEGER : FAILURE_MAX_AGE_MS);
  if (unexpectedExit && (!failure || failure.at < unexpectedExit.since)) {
    recordCodexFailureEvent(sessionPath, {
      type: 'turn.failed', message: `Provider invocation failed: ${unexpectedExit.reason}`,
    });
    failure = readCodexTurnFailure(sessionPath, FAILURE_MAX_AGE_MS);
  }
  if (!failure || handledFailures.get(sessionId) === failure.at) return null;
  handledFailures.set(sessionId, failure.at);
  if (handledFailures.size > 512) handledFailures.delete(handledFailures.keys().next().value!);
  const scheduledSequence = readLatestSessionUserSequence(sessionPath);
  const { action, attempts } = planFailedTurnRecovery(failure.transient, scheduledSequence, readRetryState(sessionPath));
  if (action === 'exhausted') {
    console.warn(`[FailedTurnRecovery] ${sessionId}: automatic retries exhausted (${attempts})`);
    return null;
  }
  if (action === 'retry') {
    const delay = Math.round(RETRY_BACKOFF_MS[attempts] * (0.8 + Math.random() * 0.4));
    console.warn(`[FailedTurnRecovery] ${sessionId}: transient failure, retry ${attempts + 1}/${RETRY_BACKOFF_MS.length} in ${Math.round(delay / 1000)}s: ${failure.message}`);
    if (scheduledSequence === null) return null;
    const attempt = attempts + 1;
    const messageId = 'transient-retry:' + createHash('sha256')
      .update(JSON.stringify([options.employeeId, sessionId, scheduledSequence, failure.at, attempt])).digest('hex');
    void (async () => {
      const dispatcher = await options.dispatcher();
      const record = await dispatcher.prepare({
        employeeId: options.employeeId, sessionId, sessionPath, messageId, userInitiated: false,
        failedTurnRetry: { failedAt: failure.at, inputSequence: scheduledSequence, attempt, dueAt: Date.now() + delay },
      });
      await dispatcher.dispatch(record);
    })().catch(error => {
      handledFailures.delete(sessionId);
      console.warn('[FailedTurnRecovery] Could not schedule the retry', error);
    });
    return 'retry';
  }
  void (async () => queuePendingTodoFollowUp({
    employeeId: options.employeeId, sessionId, sessionPath,
    mailbox: options.mailbox, dispatcher: await options.dispatcher(),
    canContinue: options.canContinue, emit: options.emit,
    readTaskContext: options.readTaskContext, escalate: options.escalate, failure: failure.message,
  }))().catch(error => console.warn('[FailedTurnRecovery] Hint was not queued', error));
  return 'hint';
}

export const DESKTOP_UPDATE_INTERRUPTION = 'A desktop update interrupted this turn';

/** The provider may be acquired after a restart or another queued user input. */
export function isPublishedFailedTurnRetryCurrent(intent: FollowUpIntent): boolean {
  const retry = intent.failedTurnRetry;
  if (!retry) return false;
  const state = readRetryState(intent.sessionPath);
  return state?.attempts === retry.attempt &&
    state.lastRetrySequence === readLatestSessionUserSequence(intent.sessionPath) &&
    readCodexTurnFailure(intent.sessionPath, Number.MAX_SAFE_INTEGER)?.at === retry.failedAt;
}

/** Publish only the original failed input, under the dispatcher's per-chat lease. */
export async function publishFailedTurnRetry(
  intent: FollowUpIntent, mailbox: RecoveryOptions['mailbox'], canContinue: RecoveryOptions['canContinue'],
  emit: RecoveryOptions['emit'],
): Promise<boolean> {
  const { sessionId, sessionPath, messageId, failedTurnRetry: retry } = intent;
  if (!retry || !await canContinue()) return false;
  const failure = readCodexTurnFailure(sessionPath, Number.MAX_SAFE_INTEGER);
  if (!failure || failure.at !== retry.failedAt || !failure.transient) return false;
  const latest = readLatestSessionUserSequence(sessionPath);
  if (latest === null || !Number.isSafeInteger(retry.attempt) || retry.attempt < 1 ||
      retry.attempt > RETRY_BACKOFF_MS.length) return false;
  // If the process exited after journaling the hint, finish the same publication.
  // A later real input supersedes it, even when the original error still exists.
  if (latest !== retry.inputSequence) {
    const last = readRecentSessionTimelineEntries(sessionPath, { roles: ['user'], limit: 1 })[0];
    if (last?.metadata?.clientMessageId !== messageId || last.sequence !== latest) return false;
  }
  if (mailbox.hasPending(sessionId) && !mailbox.hasPending(sessionId, messageId)) return false;
  const cause = failure.message === `Provider invocation failed: ${DESKTOP_UPDATE_INTERRUPTION}`
    ? DESKTOP_UPDATE_INTERRUPTION
    : `Your last turn failed with a temporary model error (${failure.message.replace(/\s+/g, ' ').slice(0, 240)})`;
  const content =
    `Hint: ${cause}. ` +
    `This is automatic retry ${retry.attempt} of ${RETRY_BACKOFF_MS.length}. Continue the task from where it stopped; ` +
    'do not repeat steps that already finished.';
  const metadata = {
    source: TODO_AUTOMATION_SOURCE, sourceDetail: TRANSIENT_RETRY_SOURCE_DETAIL,
    clientMessageId: messageId, retryAttempt: retry.attempt,
  };
  const timestamp = new Date().toISOString();
  const entry = latest === retry.inputSequence
    ? appendSessionTimelineEntry(sessionPath, { role: 'user', content, timestamp, metadata }) : undefined;
  saveRetryState(sessionPath, { lastRetrySequence: entry?.sequence ?? latest, attempts: retry.attempt });
  mailbox.queue(sessionId, content, {
    source: TODO_AUTOMATION_SOURCE, displayMessage: content, idempotencyKey: messageId,
  });
  if (entry) emit({ type: 'message_added', message: { role: 'user', content, timestamp, metadata } });
  return true;
}
