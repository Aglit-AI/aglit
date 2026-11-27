import { useEffect } from 'react';
import { useDocumentVisibility } from './useDocumentVisibility';

import {
  type MiniChatDescriptor,
  useWebChatDockStore,
  viewedUpdateScopeKey,
} from '../stores/webChatDockStore';

/** Read-only hydration. Only viewChatUpdate, called from an explicit UI action, writes a receipt. */
export function useChatViewedUpdate(chat: MiniChatDescriptor | null, enabled = true) {
  const visible = useDocumentVisibility();
  const key = chat ? viewedUpdateScopeKey(chat) : '';
  const state = useWebChatDockStore(store => store.viewedUpdates[key]);
  const epoch = useWebChatDockStore(store => store.viewedUpdateEpoch);
  const refresh = useWebChatDockStore(store => store.refreshViewedUpdate);
  useEffect(() => {
    if (!enabled || !visible || !chat?.deviceId) return;
    const read = () => {
      void refresh(chat).catch(() => undefined);
    };
    read();
    const handleAttention = (event: Event) => {
      const data = (event as CustomEvent)?.detail?.data;
      if (
        data?.sessionId === chat.sessionId &&
        data?.employeeId === chat.employeeId &&
        data?.deviceId === chat.deviceId
      )
        read();
    };
    window.addEventListener('aglit:task-notification', handleAttention);
    window.addEventListener('focus', read);
    return () => {
      window.removeEventListener('aglit:task-notification', handleAttention);
      window.removeEventListener('focus', read);
    };
  }, [enabled, epoch, key, refresh, visible]);
  return state;
}
