import type { NativeChatReadBridge, NativeChatReadScope } from '../../../desktop-app/shared/native/native-chat-read';
import type { SessionConversation } from '@aglit-ai/types';

/** Recover old local layout hints only from the original protected native reader. */
export async function readLegacyNativeChatDevice(
  bridge: NativeChatReadBridge,
  scope: NativeChatReadScope,
  chat: { sessionId: string; employeeId: string }
): Promise<string | null> {
  const sameScope = () => {
    const current = bridge.scope();
    return current?.kind === scope.kind && current.namespace === scope.namespace && current.epoch === scope.epoch;
  };
  if (!sameScope()) return null;
  const query = new URLSearchParams({ employeeId: chat.employeeId, includeMessages: 'false', includeToolExecutions: 'false' });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      bridge.read({ path: `/chats/${encodeURIComponent(chat.sessionId)}?${query}` }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Local chat owner read timed out')), 8_000); }),
    ]);
    const data = result.data as { success?: boolean; conversation?: SessionConversation } | null;
    const receipt = result.receipt;
    const conversation = data?.conversation;
    if (!sameScope() || data?.success === false || !receipt || !conversation ||
        receipt.kind !== scope.kind || receipt.namespace !== scope.namespace || receipt.epoch !== scope.epoch ||
        receipt.sessionId !== chat.sessionId || receipt.employeeId !== chat.employeeId || !receipt.deviceId ||
        conversation.id !== chat.sessionId || conversation.employeeId !== chat.employeeId ||
        conversation.sessionContext?.deviceId !== receipt.deviceId) return null;
    return receipt.deviceId;
  } finally { clearTimeout(timer); }
}
