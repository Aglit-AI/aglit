import { FOLLOW_UP_CONTINUATION_PROMPT } from './native-mailbox-continuation';
import { container } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';
import { PendingUserMessageService } from './pending-user-message-service';
import { FollowUpDispatcher } from './follow-up-dispatcher';
import { readSessionConfig } from './chat-history-service';
import { clearCompletedSessionTerminalState } from '../../runtime/desktop-conversation-lifecycle';
import {
  hasProviderInvocationOwnerForSession,
  wasSessionUserCancelled,
  readCodexNativeSessionId,
  invokeSession,
  isCurrentManagedGenerationProcess,
} from './chat-orchestrator-service';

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
      // Canonical request handling resolves provider/model and enforces native writer ownership.
      // No mailbox consumption or copied provider-selection ladder at the sending boundary.
      // This continuation is deliberately unlogged, so the request handler does not classify
      // it as an explicit user follow-up. Retire only the previous turn's completion marker.
      await clearCompletedSessionTerminalState(
        intent.sessionId,
        intent.employeeId,
        intent.sessionPath
      );
      return invokeSession({
        employeeId: intent.employeeId,
        sessionId: intent.sessionId,
        query: FOLLOW_UP_CONTINUATION_PROMPT,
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
  if (await isCurrentManagedGenerationProcess()) await getFollowUpDispatcher().reconcile(sessionId);
}
