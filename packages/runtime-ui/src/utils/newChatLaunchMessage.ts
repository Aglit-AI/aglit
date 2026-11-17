import type { SessionConversationIdentity } from '../stores/sessionConversationStore';
import {
  scopedConversationKey,
  useSessionConversationStore,
} from '../stores/sessionConversationStore';
import type { SendMessageAttachmentInput } from '../api/runtime-api';
import { withLocalUserMessageIdentity } from '../components/chat/dialog/localUserMessage';

export type NewChatLaunchMessage = SessionConversationIdentity & {
  sessionId: string;
  message: string;
  attachments?: SendMessageAttachmentInput[] | null;
};

export function appendNewChatLaunchMessage(input: NewChatLaunchMessage): string {
  const clientMessageId = `remote-new-chat-${input.sessionId}`;
  useSessionConversationStore.getState().appendMessage(
    input.sessionId,
    withLocalUserMessageIdentity({
      clientMessageId,
      role: 'user',
      content: input.message.trim(),
      timestamp: new Date(),
      status: 'queued',
      ...(input.attachments?.length ? { attachments: input.attachments as any } : {}),
      metadata: { source: 'remote_new_chat_handoff' },
    }),
    input
  );
  return clientMessageId;
}

export function markNewChatLaunchMessageSent(input: NewChatLaunchMessage, clientMessageId: string) {
  const key =
    input.deviceId && input.employeeId
      ? scopedConversationKey(input.sessionId, input)
      : input.sessionId;
  useSessionConversationStore.getState().markMessageAsSent(key, clientMessageId);
}
