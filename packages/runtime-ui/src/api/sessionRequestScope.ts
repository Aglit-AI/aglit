import { useSessionConversationStore } from '../stores/sessionConversationStore';
import { useWebChatDockStore } from '../stores/webChatDockStore';

type Binding = { deviceId?: string | null; employeeId?: string | null };
export type ApprovalOwnerScope = { deviceId: string; employeeId: string };

/** The persisted open-chat descriptor outlives the evictable transcript cache. */
export const readSessionRequestBinding = (
  sessionId: string,
  scope?: ApprovalOwnerScope
): Binding | null => {
  const matches = useWebChatDockStore
    .getState()
    .chats.filter(
      chat =>
        chat.sessionId === sessionId &&
        (!scope ||
          (chat.deviceId === scope.deviceId &&
            chat.employeeId === scope.employeeId))
    );
  if (matches.length > 1)
    throw new Error('Explicit chat scope required for colliding session IDs.');
  const saved = matches[0];
  if (saved?.deviceId) return saved;
  const conversation = useSessionConversationStore.getState().getConversation(sessionId, scope);
  const context = conversation?.sessionContext as Record<string, unknown> | undefined;
  const deviceId = context?.deviceId;
  if (typeof deviceId === 'string' && deviceId.trim()) {
    return {
      deviceId,
      employeeId: conversation?.employeeId,
    };
  }
  if (saved) throw new Error('This chat has no saved device. Reopen it from its owning employee.');
  return null;
};

/** Apply the saved binding before selecting authentication/client state. */
export const bindSessionRequestDevice = (
  path: string,
  sessionId: string | null | undefined,
  readBinding: (id: string) => Binding | null = readSessionRequestBinding
): string => {
  if (!sessionId) return path;
  const target = new URL(path, 'https://aglit.invalid');
  // Explicit scopes are required for cross-device participant operations and migrations.
  if (target.searchParams.get('deviceId')?.trim()) return path;
  const binding = readBinding(sessionId);
  if (!binding?.deviceId?.trim()) return path;
  target.searchParams.set('deviceId', binding.deviceId.trim());
  return /^https?:\/\//i.test(path)
    ? target.toString()
    : target.pathname + target.search + target.hash;
};
