import { useEffect, useState } from 'react';
import { createPublicApiClient } from '@aglit-ai/public-api-client';

import { getRemotePublicApiAuthHeaders } from '../config/api';
import { resolvePublicAccountOrigin } from '../config/publicAccountOrigin';
import { hasPersistedDockLayout, useWebChatDockStore } from '../stores/webChatDockStore';

const client = createPublicApiClient({
  baseUrl: typeof window === 'undefined' ? '' : resolvePublicAccountOrigin(window.location.origin),
  credentials: 'include',
  resolveHeaders: () => getRemotePublicApiAuthHeaders(),
});

/** One-time import for browsers without a saved dock. The browser owns subsequent layout. */
export function useOpenedChatLayout(accountScopeKey: string | null): boolean {
  const [importingAccount, setImportingAccount] = useState<string | null>(null);
  useEffect(() => {
    if (!accountScopeKey || accountScopeKey.startsWith('browser-room:') || !/^https?:$/.test(window.location.protocol)) return;
    setImportingAccount(null);
    const markerKey = 'aglit:opened-chat-layout-local:v1:' + accountScopeKey;
    const legacyReceiptKey = 'aglit:opened-chat-layout-ack:v1:' + accountScopeKey;
    const initial = useWebChatDockStore.getState();
    if (initial.accountScopeKey !== accountScopeKey) return;

    const markImported = () => localStorage.setItem(markerKey, '1');
    try {
      if (localStorage.getItem(markerKey) !== null) return;
      // A legacy receipt can represent a deliberately empty dock.
      if (hasPersistedDockLayout(accountScopeKey) || initial.chats.length > 0 ||
          localStorage.getItem(legacyReceiptKey) !== null) {
        markImported();
        return;
      }
    } catch {
      // Without durable browser storage, don't import a remote layout on every mount.
      return;
    }

    const controller = new AbortController();
    let disposed = false;
    const active = () =>
      !controller.signal.aborted &&
      useWebChatDockStore.getState().accountScopeKey === accountScopeKey;
    setImportingAccount(accountScopeKey);
    const timeout = setTimeout(() => controller.abort(), 4_000);
    const unsubscribe = useWebChatDockStore.subscribe((state, previous) => {
      if (active() && state.chats !== previous.chats) {
        try { markImported(); } catch { /* The local layout is already in use. */ }
        controller.abort();
      }
    });
    void client.invoke('/users/me/opened-chats', {}, { signal: controller.signal })
      .then(response => {
        if (!active() || !('chats' in response)) return;
        // Any intervening open, close, or cross-tab update owns the layout.
        const current = useWebChatDockStore.getState();
        if (current.chats !== initial.chats) return;
        markImported();
        if (!hasPersistedDockLayout(accountScopeKey) && response.chats?.length) {
          unsubscribe();
          current.replaceSavedChats(response.chats.map(chat => ({
            ...chat,
            openReason: 'restored',
            participants: [],
          })));
        }
      })
      .catch(error => {
        if (active()) console.warn('[OpenedChats] Legacy layout import failed', error);
      })
      .finally(() => {
        clearTimeout(timeout);
        unsubscribe();
        if (!disposed) setImportingAccount(value => value === accountScopeKey ? null : value);
      });
    return () => {
      disposed = true;
      controller.abort();
      clearTimeout(timeout);
      unsubscribe();
    };
  }, [accountScopeKey]);
  return importingAccount !== null && importingAccount === accountScopeKey;
}
