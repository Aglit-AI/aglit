import { readRecentSessionTimelineEntries } from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import { FOLLOW_UP_CONTINUATION_PROMPT } from './native-mailbox-continuation';
import { container } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';
import { PendingUserMessageService } from './pending-user-message-service';
import { isPublishedFailedTurnRetryCurrent, publishFailedTurnRetry } from './failed-turn-recovery';
import { FollowUpDispatcher } from './follow-up-dispatcher';
import { ChatHistoryService, readSessionConfig } from './chat-history-service';
import { queueProviderFollowUp } from '../provider/queue-provider-follow-up';
import { clearCompletedSessionTerminalState } from '../../runtime/desktop-conversation-lifecycle';
import { PausedToolService } from '../../runtime/desktop-approvals';
import { DurableTaskRuntimeStore } from '../../runtime/desktop-task-runtime';
import { isDurableWaitPause, isDurableWaitTaskPause } from '../task/durable-wait-run-selection';
import { hasProviderSessionLaunchClaim } from '../provider/provider-session-launch-claim';
import { assertSessionNotReassigning } from '../devices/task-reassignment-state';
import fs from 'node:fs';
import path from 'node:path';
import {
  canRecoverFailedTurn,
  hasProviderInvocationOwnerForSession,
  emitEventToSession,
  wasSessionUserCancelled,
  wasSessionClarificationRequested,
  readCodexNativeSessionId,
  invokeSession,
  isCurrentManagedGenerationProcess,
} from './chat-orchestrator-service';

const REMOVED_PROJECT_WAKE_MS = 24 * 60 * 60 * 1000;

// A saved thread can outlive the local rollout. After the native reader has
// rejected this input, wait for the original history instead of starting a
// provider every sweep. A new user message must still get its own first attempt.
function waitingForNativeHistory(sessionPath: string, acceptedAt: number): boolean {
  const config = readSessionConfig(sessionPath) as {
    nativeCodexHistory?: { originalCodexHome?: string; rolloutPath?: string; threadId?: string };
  } | null;
  const binding = config?.nativeCodexHistory;
  const home = path.join(sessionPath, '.codex-home', '.codex');
  if (binding?.originalCodexHome !== home || typeof binding.rolloutPath !== 'string' ||
      !binding.threadId || binding.threadId !== readCodexNativeSessionId(sessionPath)) return false;
  const relative = path.relative(path.join(home, 'sessions'), binding.rolloutPath);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative) ||
      !path.basename(relative).endsWith(`-${binding.threadId}.jsonl`)) return false;
  try {
    fs.statSync(binding.rolloutPath);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false;
  }
  const last = readRecentSessionTimelineEntries(sessionPath, {
    roles: ['user', 'assistant'], limit: 1,
  })[0];
  return last?.role === 'assistant' && !!last.metadata &&
    'persistedProviderFailure' in last.metadata && last.metadata.persistedProviderFailure === true &&
    typeof last.content === 'string' && last.content.includes('Native import verification rejected') &&
    new Date(last.timestamp).getTime() >= acceptedAt;
}

export function getFollowUpDispatcher(): FollowUpDispatcher {
  const mailbox = container.resolve(PendingUserMessageService);
  return new FollowUpDispatcher({
    storage: container.resolve<FileStorageManager>('StorageManager'),
    hasOwner: hasProviderInvocationOwnerForSession,
    hasPending: (sessionId, messageId) => mailbox.hasPending(sessionId, messageId),
    publishFailedTurnRetry: async intent => {
      if (!await isCurrentManagedGenerationProcess()) throw Error('Retry belongs to the current app generation');
      return publishFailedTurnRetry(intent, mailbox,
        () => canRecoverFailedTurn(intent.employeeId, intent.sessionId, intent.sessionPath),
        event => emitEventToSession(intent.sessionId, event, intent.employeeId));
    },
    canLaunchFailedTurnRetry: async intent =>
      await canRecoverFailedTurn(intent.employeeId, intent.sessionId, intent.sessionPath) &&
      isPublishedFailedTurnRetryCurrent(intent),
    stopped: (intent, acceptedAt) => {
      const config = readSessionConfig(intent.sessionPath);
      // Stop survives runtime replacement. A later human continuation gets a new intent;
      // old input and coordination cannot clear the durable Stop ordering barrier.
      const stopAudit = (config as { stopAudit?: Array<{ timestamp?: string }> } | null)?.stopAudit;
      const stoppedAt = Date.parse(stopAudit?.at(-1)?.timestamp ?? '');
      return (
        wasSessionUserCancelled(intent.sessionId) ||
        stoppedAt >= acceptedAt ||
        config?.terminalReason === 'stopped' ||
        config?.terminalReason === 'cancelled'
      );
    },
    launch: async (intent, isStillAdmitted, acceptedAt) => {
      if (!(await isCurrentManagedGenerationProcess())) return false;
      // Two answers are known without building a whole provider request: the chat is
      // already starting, or its task moved to another computer and cannot start here.
      // The input stays pending either way; the dispatcher asks again later, spaced out.
      let skipped: string | null = hasProviderSessionLaunchClaim(intent.sessionId) ? 'launch_in_flight' : null;
      let handoffForward: string | null = null;
      if (!skipped) {
        try {
          assertSessionNotReassigning(
            container.resolve<FileStorageManager>('StorageManager').userDataPath, intent.sessionPath);
        } catch (error) {
          if ((error as { code?: string } | null)?.code === 'task_reassigned') skipped = 'task_reassigned';
        }
      }
      if (skipped === 'task_reassigned') {
        // A completed hand-off forwards held input to the receiving chat. A pending one
        // keeps it here; an abandoned or returned one starts this chat normally later.
        const { forwardHeldHandoffMessage } = await import('../devices/task-handoff-message-forward');
        handoffForward = await forwardHeldHandoffMessage(
          container.resolve<FileStorageManager>('StorageManager'), intent,
        ).catch(error => {
          console.warn('[HandoffMessage] Forward failed; the message stays held', error);
          return 'failed';
        });
        if (handoffForward === 'forwarded') skipped = 'task_handoff_forwarded';
      }
      if (skipped) {
        try {
          fs.appendFileSync(path.join(intent.sessionPath, 'provider-routing-debug.jsonl'), `${JSON.stringify({
            timestamp: new Date().toISOString(), event: 'follow_up_launch_skipped', reason: skipped,
            ...(handoffForward ? { handoffForward, messageId: intent.messageId } : {}),
          })}\n`, 'utf8');
        } catch { /* diagnostics only */ }
        return false;
      }
      // A message queued for a project that has since been removed can never start: one
      // such chat was relaunched every 15 minutes for days. After a day, stop waking it.
      // The message stays in the chat's mailbox; only this wake is dropped.
      if (Date.now() - acceptedAt > REMOVED_PROJECT_WAKE_MS) {
        const config = readSessionConfig(intent.sessionPath) as
          { syncedProject?: unknown; reassignedProject?: unknown; workingDirectory?: unknown } | null;
        const directory = typeof config?.workingDirectory === 'string' ? config.workingDirectory : '';
        let removed = false;
        try {
          const { parseReassignmentProject, isSyncedProjectRegistered } = await import('../devices/task-reassignment-project');
          const project = parseReassignmentProject(config?.syncedProject ?? config?.reassignedProject);
          removed = Boolean(project) && !(directory && fs.existsSync(directory)) &&
            !await isSyncedProjectRegistered(container.resolve<FileStorageManager>('StorageManager'), project!);
        } catch (error) {
          console.warn('[FollowUpDispatcher] Could not check the queued chat\'s project', {
            sessionId: intent.sessionId, reason: error instanceof Error ? error.message : String(error) });
        }
        if (removed) {
          try {
            fs.appendFileSync(path.join(intent.sessionPath, 'provider-routing-debug.jsonl'), `${JSON.stringify({
              timestamp: new Date().toISOString(), event: 'follow_up_launch_skipped', reason: 'project_removed',
              messageId: intent.messageId,
            })}\n`, 'utf8');
          } catch { /* diagnostics only */ }
          console.warn('[FollowUpDispatcher] Dropped the wake for a queued message: its project was removed', {
            sessionId: intent.sessionId, messageId: intent.messageId });
          return 'retired';
        }
      }
      const { TaskService } = await import('../task/task-service');
      const tasks = container.resolve(TaskService);
      const task = await tasks.resolveTaskBySessionId(intent.sessionId);
      // A queued reminder or coordination message can outlive its task by weeks.
      // Never let recovery clear a closed task's terminal marker for that old wake.
      // A new human follow-up after closure still owns a turn in the same chat.
      if (task?.status === 'completed' || task?.status === 'cancelled') {
        if (!intent.userInitiated || intent.failedTurnRetry) return 'retired';
        // Input can be queued before the user cancels the run. Only a cancellation
        // in this chat supersedes it. Edits to task metadata do not establish that.
        if (
          task.latestRunChatSessionId === intent.sessionId &&
          task.latestRunStatus === 'cancelled' &&
          typeof task.latestRunFinishedAt === 'string' &&
          Date.parse(task.latestRunFinishedAt) >= acceptedAt
        ) return 'retired';
      }
      if (task?.status === 'paused') {
        // A task paused only on its own durable wake-up still reads follow-ups: they run as
        // ordinary chat turns and the paused run keeps its wake-up (EFTO-406).
        const pausedRunId = readSessionConfig(intent.sessionPath)?.taskRunId;
        const pausedRun = typeof pausedRunId === 'string'
          ? await container.resolve(DurableTaskRuntimeStore).get(pausedRunId) : null;
        if (!isDurableWaitPause(task, pausedRun) && !isDurableWaitTaskPause(task, intent.sessionId)) {
          if (!tasks.isTodoReminderPaused(task, intent.sessionId)) return false;
          const resumed = await tasks.resumeTaskForTodoFollowUp(task, intent.sessionId, async () => {
            const runId = readSessionConfig(intent.sessionPath)?.taskRunId;
            const run = typeof runId === 'string' ? await container.resolve(DurableTaskRuntimeStore).get(runId) : null;
            const current = readSessionConfig(intent.sessionPath);
            if (current?.pausedByUser || current?.taskRunId !== runId || !isStillAdmitted() ||
                container.resolve(PausedToolService).listPendingApprovalSessionIds().includes(intent.sessionId)) return false;
            if (run?.state !== 'paused') return true;
            // A reminder can pause the task after a reply has already parked its run.
            // Admit the new user message in this chat. The parked run still belongs
            // to the scheduler and must not be launched independently here.
            return intent.userInitiated && !intent.failedTurnRetry && acceptedAt >= run.updatedAt &&
              !wasSessionClarificationRequested(intent.sessionId) &&
              run.taskId === task.id && run.sessionId === intent.sessionId &&
              !run.waitCondition && !run.waitReason && !run.ownerId && !run.leaseExpiresAt &&
              !task.waitingCondition && !task.waitingResourceKey && !task.reassignment &&
              (!task.chatSessionId || task.chatSessionId === intent.sessionId);
          });
          if (!resumed) return false;
        } else if (readSessionConfig(intent.sessionPath)?.pausedByUser === true) {
          return false;
        }
      }
      const canContinue = () => isStillAdmitted() &&
        readSessionConfig(intent.sessionPath)?.pausedByUser !== true &&
        !container.resolve(PausedToolService).listPendingApprovalSessionIds().includes(intent.sessionId);
      if (!canContinue()) return false;
      if (waitingForNativeHistory(intent.sessionPath, acceptedAt)) {
        // Only defer this wake. Keep the original message, receipt and thread
        // binding intact, including across restarts and desktop updates.
        await container.resolve<FileStorageManager>('StorageManager').taskRuntime('follow-up.refused', {
          id: JSON.stringify([intent.sessionId, intent.messageId]), retryAfterMs: 5 * 60_000,
        });
        return false;
      }
      // Canonical request handling resolves provider/model and enforces native writer ownership.
      // No mailbox consumption or copied provider-selection ladder at the sending boundary.
      // This continuation is deliberately unlogged, so the request handler does not classify
      // it as an explicit user follow-up. Retire only the previous turn's completion marker.
      await clearCompletedSessionTerminalState(
        intent.sessionId,
        intent.employeeId,
        intent.sessionPath
      );
      if (!canContinue()) return false;
      return invokeSession({
        employeeId: intent.employeeId,
        sessionId: intent.sessionId,
        query: FOLLOW_UP_CONTINUATION_PROMPT,
        followUpDispatchMessageId: intent.verifiedInput ? undefined : intent.messageId,
        suppressUserMessageLog: true,
        recordUserMessage: false,
        isSubInvocation: false,
        codexResumeSessionId: readCodexNativeSessionId(intent.sessionPath),
        returnAfterStart: true,
      });
    },
  });
}

export async function reconcilePendingFollowUps(sessionId?: string): Promise<void> {
  if (!await isCurrentManagedGenerationProcess()) return;
  const dispatcher = getFollowUpDispatcher();
  if (!sessionId) await dispatcher.restoreFailedTurnRetries();
  await dispatcher.reconcile(sessionId);
}

// A process can start before it owns the generation or before a persisted input
// is due. Revisit the bounded, indexed due queue even when no provider exits.
export function startFollowUpRecovery(canSweep: () => boolean = () => true): void {
  const state = globalThis as typeof globalThis & { __aglitFollowUpRecoveryStarted?: boolean };
  if (state.__aglitFollowUpRecoveryStarted) return;
  state.__aglitFollowUpRecoveryStarted = true;
  let restored = false;
  const sweep = async (): Promise<void> => {
    try {
      if (await isCurrentManagedGenerationProcess() && canSweep()) {
        const dispatcher = getFollowUpDispatcher();
        if (!restored) {
          await dispatcher.restoreFailedTurnRetries();
          restored = true;
        }
        if (canSweep()) await dispatcher.reconcile();
      }
    } catch (error) {
      console.warn('[FollowUpDispatcher] Failed to recover queued input', error);
    } finally {
      setTimeout(sweep, 30_000).unref();
    }
  };
  void sweep();
}

/** Destination side of a hand-off forward: the same durable path as a typed follow-up. */
export async function queueForwardedHandoffMessage(options: {
  employeeId: string;
  sessionId: string;
  sessionPath: string;
  messageId: string;
  message: string;
  displayMessage: string;
  author: { kind: string; id: string; displayName: string; email?: string };
  from: { deviceId: string; sessionId: string };
}): Promise<void> {
  const { employeeId, sessionId, messageId, displayMessage } = options;
  const mailbox = container.resolve(PendingUserMessageService);
  const timestamp = new Date();
  await queueProviderFollowUp({
    employeeId, sessionId, sessionPath: options.sessionPath, messageId,
    message: options.message,
    attachments: undefined,
    metadata: {
      source: 'queued_user_message', sourceDetail: 'task_handoff_forwarded',
      author: options.author as never, forwardedFrom: options.from,
    } as never,
    dispatcher: getFollowUpDispatcher(),
    dispatchInBackground: true,
    deliver: content => mailbox.queue(sessionId, content, { displayMessage, idempotencyKey: messageId }),
    logMessage: async metadata => {
      await container.resolve(ChatHistoryService).logUserMessage(sessionId, employeeId, {
        content: displayMessage, timestamp, metadata,
      });
      emitEventToSession(sessionId, {
        type: 'message_added',
        message: {
          id: messageId, clientMessageId: messageId, role: 'user',
          content: displayMessage, timestamp: timestamp.toISOString(), metadata,
        },
      }, employeeId);
    },
  });
}

export async function queueTodoEditFollowUp(options: {
  employeeId: string;
  sessionId: string;
  sessionPath: string;
  messageId: string;
  message: string;
  /** Why the follow-up exists; defaults to a todo edit hint. */
  sourceDetail?: 'todo_edit' | 'approved_tool_result';
}): Promise<void> {
  const { employeeId, sessionId, message, messageId } = options;
  const sourceDetail = options.sourceDetail ?? 'todo_edit';
  const mailbox = container.resolve(PendingUserMessageService);
  const timestamp = new Date();
  await queueProviderFollowUp({
    ...options,
    attachments: undefined,
    metadata: { source: 'queued_user_message', sourceDetail, author: { kind: 'system', id: 'automated-follow-up', displayName: 'System' } },
    dispatcher: getFollowUpDispatcher(),
    dispatchInBackground: true,
    deliver: content => mailbox.queue(sessionId, content, {
      source: sourceDetail, displayMessage: message, idempotencyKey: messageId,
    }),
    logMessage: async metadata => {
      await container.resolve(ChatHistoryService).logUserMessage(sessionId, employeeId, {
        content: message, timestamp, metadata,
      });
      emitEventToSession(sessionId, {
        type: 'message_added',
        message: {
          id: messageId, clientMessageId: messageId, role: 'user',
          content: message, timestamp: timestamp.toISOString(), metadata,
        },
      }, employeeId);
    },
  });
}
