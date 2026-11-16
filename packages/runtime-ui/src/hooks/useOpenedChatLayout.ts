import { resolvePublicAccountOrigin } from '../config/publicAccountOrigin';
import { useEffect, useState } from 'react';
import { createPublicApiClient } from '@aglit-ai/public-api-client';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import { getRemotePublicApiAuthHeaders } from '../config/api';
import {
  miniChatIdentityKey,
  useWebChatDockStore,
  type MiniChatDescriptor,
} from '../stores/webChatDockStore';

type Chat = components['schemas']['PublicApiOpenedChat'];
const client = createPublicApiClient({
  baseUrl: typeof window === 'undefined' ? '' : resolvePublicAccountOrigin(window.location.origin),
  credentials: 'include',
  resolveHeaders: () => getRemotePublicApiAuthHeaders(),
});
export const openedChatLayout = (chats: MiniChatDescriptor[]): Chat[] =>
  chats
    .filter(chat => Boolean(chat.deviceId && chat.employeeId && chat.sessionId))
    .slice(-200)
    .map(chat => ({
      sessionId: chat.sessionId,
      employeeId: chat.employeeId,
      deviceId: chat.deviceId!,
      title: chat.title.slice(0, 500),
      minimized: chat.minimized === true,
    }));

/** Preserve opens/closes made while the account snapshot was in flight. */
export function reconcileOpenedChatLayout(
  saved: Chat[],
  initial: MiniChatDescriptor[],
  current: MiniChatDescriptor[]
): MiniChatDescriptor[] {
  const before = new Map(initial.map(chat => [miniChatIdentityKey(chat), chat]));
  const now = new Map(current.map(chat => [miniChatIdentityKey(chat), chat]));
  const result = new Map(
    saved.map(chat => {
      const key = miniChatIdentityKey(chat);
      const cached = before.get(key);
      return [
        key,
        {
          ...cached,
          ...chat,
          // A delayed account snapshot must not turn a chat opened in this
          // mounted page into a saved window requiring fresh authorization.
          openReason: cached?.openReason ?? 'restored',
          participants: cached?.participants ?? [],
        } as MiniChatDescriptor,
      ];
    })
  );
  for (const key of before.keys()) if (!now.has(key)) result.delete(key);
  for (const [key, chat] of now) {
    if (!before.has(key) || JSON.stringify(chat) !== JSON.stringify(before.get(key)))
      result.set(key, chat);
  }
  return [...result.values()];
}

export function useOpenedChatLayout(accountScopeKey: string | null) {
  const [restoredAccount, setRestoredAccount] = useState<string | null>(null);
  useEffect(() => {
    if (!accountScopeKey || !/^https?:$/.test(window.location.protocol)) return;
    const acknowledgementKey = 'aglit:opened-chat-layout-ack:v1:' + accountScopeKey;
    let cancelled = false,
      ready = false,
      writing = false;
    let applyingServer = false;
    let lastSaved = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const active = () =>
      !cancelled && useWebChatDockStore.getState().accountScopeKey === accountScopeKey;
    const initial = useWebChatDockStore.getState().chats;
    const save = async () => {
      if (!active() || !ready || writing) return;
      const chats = openedChatLayout(useWebChatDockStore.getState().chats);
      const snapshot = JSON.stringify(chats);
      if (snapshot === lastSaved) return;
      writing = true;
      try {
        await client.invoke('/users/me/opened-chats', { chats });
        if (active()) {
          lastSaved = snapshot;
          // A close during this write already saved a newer local layout. Keep
          // that receipt so a reload before the next write cannot reopen it.
          if (JSON.stringify(openedChatLayout(useWebChatDockStore.getState().chats)) !== snapshot)
            return;
          try {
            localStorage.setItem(
              acknowledgementKey,
              JSON.stringify({ at: Date.now(), chats, saved: true })
            );
          } catch {
            /* Local acknowledgement is best effort. */
          }
        }
      } catch (error) {
        console.warn('[OpenedChats] Layout save failed; local cache retained', error);
      } finally {
        writing = false;
        if (
          active() &&
          JSON.stringify(openedChatLayout(useWebChatDockStore.getState().chats)) !== snapshot
        )
          schedule();
      }
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        void save();
      }, 1000);
    };
    const unsubscribe = useWebChatDockStore.subscribe((state, previous) => {
      if (
        active() &&
        !applyingServer &&
        state.chats !== previous.chats &&
        JSON.stringify(openedChatLayout(state.chats)) !==
          JSON.stringify(openedChatLayout(previous.chats))
      ) {
        try {
          localStorage.setItem(
            acknowledgementKey,
            JSON.stringify({ at: Date.now(), chats: openedChatLayout(state.chats), saved: false })
          );
        } catch {
          /* Preserve in-memory state when cache is unavailable. */
        }
        if (ready) schedule();
      }
    });
    void (async () => {
      try {
        const response = await client.invoke('/users/me/opened-chats', {});
        if (!active() || !('chats' in response)) return;
        let saved = response.chats;
        let acknowledged = false;
        // KV can return an older snapshot for a minute after an acknowledged write.
        // Preserve our own recent opens/closes across reload instead of replaying it.
        try {
          const ack = JSON.parse(localStorage.getItem(acknowledgementKey) || 'null');
          if (
            ack &&
            typeof ack.at === 'number' &&
            (ack.saved === false || Date.now() - ack.at < 120_000) &&
            Date.now() >= ack.at &&
            Array.isArray(ack.chats)
          ) {
            saved = ack.chats;
            acknowledged = ack.saved === true;
          }
        } catch {
          /* Use the authenticated server snapshot on malformed cache. */
        }
        if (saved !== null) {
          lastSaved = JSON.stringify(acknowledged ? saved : response.chats);
          applyingServer = true;
          useWebChatDockStore
            .getState()
            .replaceSavedChats(
              reconcileOpenedChatLayout(saved, initial, useWebChatDockStore.getState().chats)
            );
          applyingServer = false;
        }
        ready = true;
        if (JSON.stringify(openedChatLayout(useWebChatDockStore.getState().chats)) !== lastSaved)
          schedule();
      } catch (error) {
        console.warn('[OpenedChats] Layout restore failed; local cache retained', error);
      } finally {
        if (active()) setRestoredAccount(accountScopeKey);
      }
    })();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      unsubscribe();
    };
  }, [accountScopeKey]);
  return Boolean(
    accountScopeKey &&
    typeof window !== 'undefined' &&
    /^https?:$/.test(window.location.protocol) &&
    restoredAccount !== accountScopeKey
  );
}
