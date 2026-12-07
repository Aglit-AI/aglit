import { Bot, ChevronsDownUp, ChevronsUpDown, MessageSquare } from 'lucide-react';

import { useWebChatDockStore } from '../../../stores/webChatDockStore';
import { ASK_ONCALL_TITLE } from './AskOncallButton';
import { useOpenWindowedChat } from './WindowedChatButton';
import { STREAM_ACTION_CLASS } from './streamActionSlot';

const LIGHT_ACTION_CLASS =
  'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-900 shadow-sm transition hover:bg-neutral-50 disabled:opacity-60 sm:h-10';

/**
 * Chat, Collapse/Expand Chats and (when the page offers it) Ask Oncall, in that order,
 * with the same icons everywhere: white buttons on pages such as Tasks, dark ones over
 * a desktop stream.
 */
export function ChatWorkspaceControls({
  employeeId,
  deviceId,
  tone = 'light',
  onAskOncall,
  askingOncall = false,
}: {
  employeeId?: string | null;
  deviceId?: string | null;
  tone?: 'light' | 'dark';
  onAskOncall?: () => void;
  askingOncall?: boolean;
}) {
  const anyExpanded = useWebChatDockStore(state => state.chats.some(chat => !chat.minimized));
  const hasChats = useWebChatDockStore(state => state.chats.length > 0);
  const toggleChatBodies = useWebChatDockStore(state => state.toggleChatBodies);
  const { openChat, busy } = useOpenWindowedChat(employeeId, deviceId);
  const dark = tone === 'dark';
  const buttonClass = dark ? STREAM_ACTION_CLASS : LIGHT_ACTION_CLASS;
  const iconClass = dark ? 'h-3.5 w-3.5 shrink-0' : 'h-4 w-4 shrink-0';
  const toggleLabel = anyExpanded ? 'Collapse Chats' : 'Expand Chats';
  return (
    <div className={`flex items-center ${dark ? 'gap-1.5' : 'gap-2'} [html[data-aglit-mobile-layout=true]_&]:hidden`}>
      <button type="button" onClick={() => { void openChat(); }} disabled={busy || !employeeId?.trim()}
        aria-busy={busy || undefined} className={buttonClass} title="New chat" aria-label="New chat">
        <MessageSquare className={iconClass} aria-hidden="true" />
        <span className="aglit-stream-chat-workspace-label">Chat</span>
      </button>
      <button type="button" onClick={toggleChatBodies} disabled={!hasChats} className={buttonClass}
        title={toggleLabel} aria-label={toggleLabel}>
        {anyExpanded
          ? <ChevronsDownUp className={iconClass} aria-hidden="true" />
          : <ChevronsUpDown className={iconClass} aria-hidden="true" />}
        <span className="aglit-stream-chat-workspace-label">{toggleLabel}</span>
      </button>
      {onAskOncall ? (
        <button type="button" onClick={onAskOncall} disabled={askingOncall} aria-busy={askingOncall || undefined}
          className={buttonClass} title={ASK_ONCALL_TITLE} aria-label={ASK_ONCALL_TITLE}>
          <Bot className={iconClass} aria-hidden="true" />
          <span className="aglit-stream-chat-workspace-label">{askingOncall ? 'Opening…' : ASK_ONCALL_TITLE}</span>
        </button>
      ) : null}
    </div>
  );
}
