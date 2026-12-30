import { ChevronsDownUp, ChevronsUpDown } from 'lucide-react';

import { useWebChatDockStore } from '../../../stores/webChatDockStore';
import { STREAM_ACTION_CLASS } from './streamActionSlot';

const LIGHT_ACTION_CLASS =
  'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-900 shadow-sm transition hover:bg-neutral-50 disabled:opacity-60 sm:h-10';
// Windowed chats are a desktop surface.
const DESKTOP_ONLY_CLASS = '[html[data-aglit-mobile-layout=true]_&]:hidden';

export function ChatWorkspaceControls({ tone = 'light' }: { tone?: 'light' | 'dark' }) {
  const anyExpanded = useWebChatDockStore(state => state.chats.some(chat => !chat.minimized));
  const hasChats = useWebChatDockStore(state => state.chats.length > 0);
  const toggleChatBodies = useWebChatDockStore(state => state.toggleChatBodies);
  if (!hasChats) return null;
  const dark = tone === 'dark';
  const buttonClass = dark ? STREAM_ACTION_CLASS : LIGHT_ACTION_CLASS;
  const iconClass = dark ? 'h-3.5 w-3.5 shrink-0' : 'h-4 w-4 shrink-0';
  const toggleLabel = anyExpanded ? 'Collapse Chats' : 'Expand Chats';
  return (
    <button type="button" onClick={toggleChatBodies} className={`${buttonClass} ${DESKTOP_ONLY_CLASS}`}
      title={toggleLabel} aria-label={toggleLabel}>
      {anyExpanded
        ? <ChevronsDownUp className={iconClass} aria-hidden="true" />
        : <ChevronsUpDown className={iconClass} aria-hidden="true" />}
      <span className="aglit-stream-chat-workspace-label">{toggleLabel}</span>
    </button>
  );
}
