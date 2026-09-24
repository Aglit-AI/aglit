import * as path from 'path';

import { readFirstSessionTimelineMatches } from '../chat/session-timeline-log';
import { runIdempotentQueuedChatMessage } from '../tool/first-party-providers/system/tools/chat-queue-idempotency';
import { persistRequestAttachments } from './request-attachments';

/** The HTTP/SSE active-provider path must preserve the same turn on tunnel retries. */
export async function queueProviderFollowUp(options: {
  agentId: string;
  sessionId: string;
  sessionPath: string;
  messageId: string;
  message: string;
  attachments: unknown;
  metadata: Record<string, unknown>;
  logMessage: (metadata: Record<string, unknown>) => Promise<void>;
  deliver: (message: string) => void;
}): Promise<void> {
  const { agentId, sessionId, sessionPath, messageId, message } = options;
  await runIdempotentQueuedChatMessage(
    `provider:${agentId}:${sessionId}:${messageId}`,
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
        agentId,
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
      options.deliver(deliveryMessage);
      await options.logMessage({
        ...options.metadata,
        messageId,
        clientMessageId: messageId,
        ...(attachments.length ? { attachments } : {}),
      });
      return { content: [] };
    }
  );
}
