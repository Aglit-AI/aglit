import { useWebChatDockStore } from '../../../stores/webChatDockStore';
import { WindowedChatButton } from './WindowedChatButton';

export function ChatWorkspaceControls({ employeeId, deviceId }: { employeeId?: string | null; deviceId?: string | null }) {
  const anyExpanded = useWebChatDockStore(state => state.chats.some(chat => !chat.minimized));
  const hasChats = useWebChatDockStore(state => state.chats.length > 0);
  const toggleChatBodies = useWebChatDockStore(state => state.toggleChatBodies);
  return (
    <div className="flex items-center gap-2 [html[data-aglit-mobile-layout=true]_&]:hidden">
      <WindowedChatButton employeeId={employeeId} deviceId={deviceId} />
      <button
        type="button"
        disabled={!hasChats}
        onClick={toggleChatBodies}
        className="inline-flex h-9 shrink-0 items-center justify-center rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-900 shadow-sm transition hover:bg-neutral-50 disabled:opacity-60 sm:h-10"
      >
        {anyExpanded ? 'Collapse Chats' : 'Expand Chats'}
      </button>
    </div>
  );
}
