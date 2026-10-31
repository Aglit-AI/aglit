import type { SessionMessage } from '@aglit-ai/types';

import { ensureClientMessageId } from './chatDialogStateHistory';
import { withLocalUserMessageIdentity } from './localUserMessage';

export const resolveChatSendText = (message: string, hasAttachments: boolean): string =>
  message.trim() || (hasAttachments ? 'Attached files.' : '');

export const buildRecordedUserMessage = (
  content: string,
  attachments: SessionMessage['attachments'] | null,
  requestedClientMessageId?: string
): SessionMessage =>
  withLocalUserMessageIdentity({
    role: 'user',
    content,
    timestamp: new Date(),
    ...(requestedClientMessageId?.trim()
      ? { clientMessageId: requestedClientMessageId.trim() }
      : {}),
    ...(attachments?.length ? { attachments } : {}),
  });

export const resolveTurnId = (
  requestedClientMessageId: string | undefined,
  recordedMessage: SessionMessage | null
): string => {
  const requested = requestedClientMessageId?.trim() ?? '';
  return requested || (recordedMessage ? ensureClientMessageId(recordedMessage) : '');
};

export const resolveCompletedSessionSendGates = ({
  sessionEnded,
  sessionStopped = false,
  sendInFlight,
  sessionStreaming,
  pendingApproval,
}: {
  sessionEnded: boolean;
  sessionStopped?: boolean;
  sendInFlight: boolean;
  sessionStreaming: boolean;
  pendingApproval: boolean;
}) =>
  sessionEnded || sessionStopped
    ? { sendInFlight: false, sessionStreaming: false, pendingApproval: false }
    : { sendInFlight, sessionStreaming, pendingApproval };

export const shouldQueueDurableSessionFollowUp = ({
  hasSessionId,
  hasAttachments,
  voiceMode,
  browserVoice = false,
  recordUserMessage,
}: {
  sessionEnded: boolean;
  sessionStopped?: boolean;
  hasSessionId: boolean;
  hasAttachments: boolean;
  voiceMode: boolean;
  browserVoice?: boolean;
  recordUserMessage: boolean;
}) =>
  // Existing text turns are durable follow-ups regardless of cached activity.
  // Employee navigation and missed terminal snapshots must not choose a competing
  // provider invocation or bypass the backend's wakeup reconciliation.
  hasSessionId && !hasAttachments && (!voiceMode || browserVoice) && recordUserMessage;
