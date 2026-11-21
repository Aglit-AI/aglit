import * as path from 'path';
import type { UserMessageInput } from '@aglit-ai/types';

import { readFirstSessionTimelineMatches } from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import { runIdempotentQueuedChatMessage } from '../tool/first-party-providers/system/tools/chat-queue-idempotency';
import { persistRequestAttachments } from './request-attachments';
import type { FollowUpDispatcher } from '../chat/follow-up-dispatcher';

/** The HTTP/SSE active-provider path must preserve the same turn on tunnel retries. */
export async function queueProviderFollowUp(options: {
  employeeId: string;
  sessionId: string;
  sessionPath: string;
  messageId: string;
  message: string;
  attachments: unknown;
  metadata: UserMessageInput['metadata'];
  logMessage: (metadata: UserMessageInput['metadata']) => Promise<void>;
  deliver: (message: string) => void;
  dispatcher: FollowUpDispatcher;
  dispatchInBackground?: boolean;
}): Promise<void> {
  const { employeeId, sessionId, sessionPath, messageId, message } = options;
  await runIdempotentQueuedChatMessage(
    `provider:${employeeId}:${sessionId}:${messageId}`,
    async () => {
      // The persisted timeline covers retries after a process restart or cache expiry.
      const existing = readFirstSessionTimelineMatches(sessionPath, {
        limit: 1,
        roles: ['user'],
        predicate: entry =>
          (entry.metadata as Record<string, unknown> | undefined)?.clientMessageId === messageId,
      })[0];
      if (existing) return { content: [] };

      const { attachments } = await persistRequestAttachments({
        attachments: options.attachments,
        employeeId,
        sessionId,
        sessionPath,
      });
      const deliveryMessage = attachments.length
        ? `${message}\n\nThe user attached these files. Inspect them using their absolute file paths:\n${attachments
            .map(
              attachment =>
                `- ${attachment.name}: ${path.resolve(sessionPath, attachment.relativePath!)}`
            )
            .join('\n')}`
        : message;
      // Queue before the timeline acknowledgement. The mailbox deduplicates the same ID
      // if logging fails; never acknowledge text while silently dropping its attachments.
      const intent = await options.dispatcher.prepare({
        employeeId,
        sessionId,
        sessionPath,
        messageId,
        userInitiated: true,
      });
      options.deliver(deliveryMessage);
      await options.logMessage({
        ...options.metadata,
        messageId,
        clientMessageId: messageId,
        ...(attachments.length ? { attachments } : {}),
      });
      await options.dispatcher.ready(intent);
      const dispatch = options.dispatcher.dispatch(intent).catch(error => {
        console.warn('[ProviderFollowUp] Follow-up remains durably pending', error);
      });
      if (!options.dispatchInBackground) await dispatch;
      return { content: [] };
    }
  );
}
