import { ChatWorkspaceControls } from './ChatWorkspaceControls';

/**
 * Chat, Collapse/Expand Chats and Ask Oncall over the desktop stream: the same shared
 * controls, order and icons as the Tasks page, in their dark style.
 * Windowed chats are a desktop surface, so the group is hidden on the mobile layout.
 */
export function StreamChatWorkspaceActions({
  employeeId,
  deviceId,
  onAskOncall,
  askingOncall = false,
}: {
  employeeId?: string | null;
  deviceId?: string | null;
  onAskOncall?: () => void;
  askingOncall?: boolean;
}) {
  return (
    <div
      role="group"
      aria-label="Chat actions"
      data-testid="stream-chat-workspace-actions"
      className="absolute right-2 top-2 z-[60] flex max-w-[calc(100%-3.5rem)] items-center [html[data-aglit-mobile-layout=true]_&]:hidden"
    >
      <ChatWorkspaceControls employeeId={employeeId} deviceId={deviceId} tone="dark"
        onAskOncall={onAskOncall} askingOncall={askingOncall} />
    </div>
  );
}
