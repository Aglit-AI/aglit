import path from 'path';
import { container } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';
import { PendingUserMessageService } from './pending-user-message-service';
import { FollowUpDispatcher } from './follow-up-dispatcher';
import { readSessionConfig } from './chat-history-service';
import { writeSessionConfigFile } from './session-config-utils';
import { clearCompletedSessionTerminalState } from './session-lifecycle-state-service';
import {
  hasProviderInvocationOwnerForSession,
  wasSessionUserCancelled,
  extractLatestCodexSessionIdFromLog,
  invokeSession,
  isCurrentManagedGenerationProcess,
} from './chat-orchestrator-service';
import { extractLatestGrokSessionId } from '../provider/adapters/grok-adapter';

export function getFollowUpDispatcher(): FollowUpDispatcher {
  const mailbox = container.resolve(PendingUserMessageService);
  return new FollowUpDispatcher({
    storage: container.resolve<FileStorageManager>('StorageManager'),
    hasOwner: hasProviderInvocationOwnerForSession,
    hasPending: (sessionId, messageId) => mailbox.hasPending(sessionId, messageId),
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
    launch: async intent => {
      if (!(await isCurrentManagedGenerationProcess())) return false;
      const { TaskSchedulerService } = await import('../task/task-scheduler-service');
      const taskRunIdentity = await container
        .resolve(TaskSchedulerService)
        .resumePausedTaskRunForSession(intent.sessionId);
      if (taskRunIdentity) {
        await writeSessionConfigFile(path.join(intent.sessionPath, 'session-config.json'), {
          ...readSessionConfig(intent.sessionPath),
          taskId: taskRunIdentity.taskId,
          taskRunId: taskRunIdentity.runId,
          taskRunOwnerId: taskRunIdentity.ownerId,
          updatedAt: new Date().toISOString(),
        });
      }
      // Canonical request handling resolves provider/model and enforces native writer ownership.
      // No mailbox consumption or copied provider-selection ladder at the sending boundary.
      // This continuation is deliberately unlogged, so the request handler does not classify
      // it as an explicit user follow-up. Retire only the previous turn's completion marker.
      await clearCompletedSessionTerminalState(
        intent.sessionId,
        intent.agentId,
        intent.sessionPath
      );
      return invokeSession({
        agentId: intent.agentId,
        sessionId: intent.sessionId,
        query:
          'Continue this existing conversation. Process pending follow-ups in arrival order before resuming prior work.',
        suppressUserMessageLog: true,
        recordUserMessage: false,
        isSubInvocation: false,
        taskRunIdentity: taskRunIdentity ?? undefined,
        codexResumeSessionId: extractLatestCodexSessionIdFromLog(
          path.join(intent.sessionPath, 'codex-cli.log')
        ),
        grokResumeSessionId: extractLatestGrokSessionId(intent.sessionPath),
        returnAfterStart: true,
      });
    },
  });
}

export async function reconcilePendingFollowUps(sessionId?: string): Promise<void> {
  if (await isCurrentManagedGenerationProcess()) await getFollowUpDispatcher().reconcile(sessionId);
}
