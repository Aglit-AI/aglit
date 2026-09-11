import { useEffect } from 'react';
import { REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT } from '../config/api-auth-storage';

import {
  type MiniChatDescriptor,
  useWebChatDockStore,
  viewedUpdateScopeKey,
} from '../stores/webChatDockStore';

/** Read-only hydration. Only viewChatUpdate, called from an explicit UI action, writes a receipt. */
export function useChatViewedUpdate(chat: MiniChatDescriptor | null) {
  const key = chat ? viewedUpdateScopeKey(chat) : '';
  const state = useWebChatDockStore(store => store.viewedUpdates[key]);
  const refresh = useWebChatDockStore(store => store.refreshViewedUpdate);
  useEffect(() => {
    if (!chat?.deviceId || !chat.workspaceId) return;
    const read = () => {
      void refresh(chat).catch(() => undefined);
    };
    read();
    const handleAttention = (event: Event) => {
      const data = (event as CustomEvent)?.detail?.data;
      if (
        data?.sessionId === chat.sessionId &&
        data?.agentId === chat.agentId &&
        data?.deviceId === chat.deviceId &&
        data?.workspaceId === chat.workspaceId
      )
        read();
    };
    window.addEventListener('aglit:task-notification', handleAttention);
    window.addEventListener('focus', read);
    window.addEventListener(REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT, read);
    return () => {
      window.removeEventListener('aglit:task-notification', handleAttention);
      window.removeEventListener('focus', read);
      window.removeEventListener(REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT, read);
    };
  }, [key, refresh]);
  return state;
}
