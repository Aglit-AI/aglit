import { Bot, ChevronsDownUp, ChevronsUpDown } from 'lucide-react';

import { useWebChatDockStore } from '../../../stores/webChatDockStore';
import { ASK_ONCALL_TITLE } from './AskOncallButton';
import { STREAM_ACTION_CLASS } from './streamActionSlot';

const LIGHT_ACTION_CLASS =
  'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-900 shadow-sm transition hover:bg-neutral-50 disabled:opacity-60 sm:h-10';
// Windowed chats are a desktop surface; Ask Oncall stays on the mobile layout.
const DESKTOP_ONLY_CLASS = '[html[data-aglit-mobile-layout=true]_&]:hidden';

/**
 * The one place that decides which chat workspace buttons a page shows:
 * Collapse/Expand Chats and Ask Oncall, with the same icons everywhere:
 * white buttons on the Tasks and Projects pages, dark ones over a desktop stream.
 * - Collapse/Expand Chats shows only while windowed chats exist and sits beside fullscreen on streams.
 * - Ask Oncall shows only when the page passes `onAskOncall` (Tasks and Projects).
 */
export function ChatWorkspaceControls({
  tone = 'light',
  onAskOncall,
  askingOncall = false,
}: {
  tone?: 'light' | 'dark';
  onAskOncall?: () => void;
  askingOncall?: boolean;
}) {
  const anyExpanded = useWebChatDockStore(state => state.chats.some(chat => !chat.minimized));
  const hasChats = useWebChatDockStore(state => state.chats.length > 0);
  const toggleChatBodies = useWebChatDockStore(state => state.toggleChatBodies);
  if (!hasChats && !onAskOncall) return null;
  const dark = tone === 'dark';
  const buttonClass = dark ? STREAM_ACTION_CLASS : LIGHT_ACTION_CLASS;
  const iconClass = dark ? 'h-3.5 w-3.5 shrink-0' : 'h-4 w-4 shrink-0';
  const toggleLabel = anyExpanded ? 'Collapse Chats' : 'Expand Chats';
  return (
    <div className={`flex items-center ${dark ? 'gap-1.5' : 'gap-2'}`}>
      {hasChats ? (
        <button type="button" onClick={toggleChatBodies} className={`${buttonClass} ${DESKTOP_ONLY_CLASS} ${dark ? 'order-last' : ''}`}
          title={toggleLabel} aria-label={toggleLabel}>
          {anyExpanded
            ? <ChevronsDownUp className={iconClass} aria-hidden="true" />
            : <ChevronsUpDown className={iconClass} aria-hidden="true" />}
          <span className="aglit-stream-chat-workspace-label">{toggleLabel}</span>
        </button>
      ) : null}
      {onAskOncall ? (
        <button type="button" onClick={onAskOncall} disabled={askingOncall} aria-busy={askingOncall || undefined}
          className={`${buttonClass} disabled:cursor-wait`} title={ASK_ONCALL_TITLE} aria-label={ASK_ONCALL_TITLE}>
          <Bot className={iconClass} aria-hidden="true" />
          <span className="aglit-stream-chat-workspace-label">{askingOncall ? 'Opening…' : ASK_ONCALL_TITLE}</span>
        </button>
      ) : null}
    </div>
  );
}
