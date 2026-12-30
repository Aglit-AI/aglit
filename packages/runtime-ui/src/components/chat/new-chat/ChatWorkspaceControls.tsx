import { ChevronDown, ChevronUp } from 'lucide-react';

import { useWebChatDockStore } from '../../../stores/webChatDockStore';

export function ChatWorkspaceControls() {
  const anyExpanded = useWebChatDockStore(state => state.chats.some(chat => !chat.minimized));
  const hasChats = useWebChatDockStore(state => state.chats.length > 0);
  const toggleChatBodies = useWebChatDockStore(state => state.toggleChatBodies);
  if (!hasChats) return null;
  const toggleLabel = anyExpanded ? 'Collapse Chats' : 'Expand Chats';
  const Icon = anyExpanded ? ChevronDown : ChevronUp;
  return (
    <button
      type="button"
      onClick={toggleChatBodies}
      title={toggleLabel}
      aria-label={toggleLabel}
      aria-expanded={anyExpanded}
      className="grid size-10 place-items-center rounded-lg border border-[var(--aglit-new-chat-hairline)] bg-[var(--aglit-new-chat-surface)] text-[var(--aglit-new-chat-ink)] shadow-sm transition hover:bg-[var(--aglit-new-chat-stage)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 [html[data-aglit-mobile-layout=true]_&]:hidden"
    >
      <Icon size={18} aria-hidden="true" />
    </button>
  );
}
