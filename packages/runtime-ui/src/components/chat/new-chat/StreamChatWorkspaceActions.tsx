import { ChatWorkspaceControls } from './ChatWorkspaceControls';

/**
 * The shared chat workspace controls over the desktop stream, in their dark style
 * (ChatWorkspaceControls decides which buttons show).
 * Windowed chats are a desktop surface, so the group is hidden on the mobile layout.
 */
export function StreamChatWorkspaceActions({
  employeeId,
  deviceId,
  showChat = true,
  onAskOncall,
  askingOncall = false,
}: {
  employeeId?: string | null;
  deviceId?: string | null;
  showChat?: boolean;
  onAskOncall?: () => void;
  askingOncall?: boolean;
}) {
  return (
    <div
      role="group"
      aria-label="Chat actions"
      data-testid="stream-chat-workspace-actions"
      className="pointer-events-auto ml-auto flex shrink-0 items-center empty:hidden"
    >
      <ChatWorkspaceControls employeeId={employeeId} deviceId={deviceId} tone="dark" showChat={showChat}
        onAskOncall={onAskOncall} askingOncall={askingOncall} />
    </div>
  );
}
