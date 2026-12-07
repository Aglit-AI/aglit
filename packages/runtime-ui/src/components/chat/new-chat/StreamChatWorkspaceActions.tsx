import { Bot, ChevronsDownUp, ChevronsUpDown, MessageSquare } from 'lucide-react';

import { useWebChatDockStore } from '../../../stores/webChatDockStore';
import { ASK_ONCALL_TITLE } from './AskOncallButton';
import { useOpenWindowedChat } from './WindowedChatButton';

// Same dark backing as the stream's expand button, in a smaller size.
const ACTION_CLASS =
  'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-black/60 px-2.5 text-xs font-medium text-white transition hover:bg-black/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 disabled:opacity-60';

/**
 * Ask Oncall, Chat and Collapse/Expand Chats for a chat expanded beside the stream.
 * The composer steps aside in that mode, so these float just left of the stream's
 * expand button, like the same controls on the Tasks and Projects pages.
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
  const anyExpanded = useWebChatDockStore(state => state.chats.some(chat => !chat.minimized));
  const hasChats = useWebChatDockStore(state => state.chats.length > 0);
  const toggleChatBodies = useWebChatDockStore(state => state.toggleChatBodies);
  const { openChat, busy } = useOpenWindowedChat(employeeId, deviceId);
  const toggleLabel = anyExpanded ? 'Collapse Chats' : 'Expand Chats';
  return (
    <div
      role="group"
      aria-label="Chat actions"
      data-testid="stream-chat-workspace-actions"
      className="absolute right-[3rem] top-2 z-[60] flex max-w-[calc(100%-3.5rem)] items-center gap-1.5 [html[data-aglit-mobile-layout=true]_&]:hidden"
    >
      <button type="button" onClick={onAskOncall} disabled={askingOncall || !onAskOncall} aria-busy={askingOncall || undefined}
        className={ACTION_CLASS} title={onAskOncall ? ASK_ONCALL_TITLE : `${ASK_ONCALL_TITLE}: select a project first`} aria-label={ASK_ONCALL_TITLE}>
        <Bot className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="aglit-stream-chat-workspace-label">{askingOncall ? 'Opening…' : ASK_ONCALL_TITLE}</span>
      </button>
      <button type="button" onClick={() => { void openChat(); }} disabled={busy || !employeeId?.trim()}
        aria-busy={busy || undefined} className={ACTION_CLASS} title="New chat" aria-label="New chat">
        <MessageSquare className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="aglit-stream-chat-workspace-label">Chat</span>
      </button>
      <button type="button" onClick={toggleChatBodies} disabled={!hasChats} className={ACTION_CLASS}
        title={toggleLabel} aria-label={toggleLabel}>
        {anyExpanded
          ? <ChevronsDownUp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          : <ChevronsUpDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
        <span className="aglit-stream-chat-workspace-label">{toggleLabel}</span>
      </button>
    </div>
  );
}
