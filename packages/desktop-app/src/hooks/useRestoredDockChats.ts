import { useEffect, useRef, useState } from 'react';
import type { SessionConversation } from '@aglit-ai/types';

import { getRuntimeAPI } from '../api/runtime-api';
import { IdentityBoundedQueue } from '../components/chat/multi-chat/identityBoundedQueue';
import { REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT } from '../config/api-auth-storage';
import { type MiniChatDescriptor, miniChatIdentityKey } from '../stores/webChatDockStore';
import {
  type AuthorizedRemoteScope,
  isAuthorizedRemoteScope,
} from '../utils/remoteBootstrapFailurePolicy';

/** Restoring a saved layout requires a fresh read of each otherwise-unverified chat. */
export function useRestoredDockChats(
  chats: MiniChatDescriptor[],
  accountScopeKey: string | null,
  authorizedScopes?: AuthorizedRemoteScope[]
): string[] {
  const [verified, setVerified] = useState<{ account: string | null; keys: string[] }>({
    account: null,
    keys: [],
  });
  const [refreshEpoch, setRefreshEpoch] = useState(0);
  const [queue] = useState(() => new IdentityBoundedQueue(1));
  const generation = useRef(0);
  const accountRef = useRef(accountScopeKey);
  const chatsRef = useRef(chats);
  const scopesRef = useRef(authorizedScopes);
  const verifiedRef = useRef(verified);
  accountRef.current = accountScopeKey;
  chatsRef.current = chats;
  scopesRef.current = authorizedScopes;
  verifiedRef.current = verified;
  const identityKey = JSON.stringify(chats.map(miniChatIdentityKey));
  const scopeKey = JSON.stringify(authorizedScopes);

  useEffect(() => {
    const refresh = () => {
      // Prior read results are not durable permissions and never survive revalidation.
      setVerified({ account: accountRef.current, keys: [] });
      verifiedRef.current = { account: accountRef.current, keys: [] };
      setRefreshEpoch(epoch => epoch + 1);
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener(REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT, refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener(REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT, refresh);
    };
  }, []);

  useEffect(() => {
    if (verifiedRef.current.account !== accountScopeKey) {
      const empty = { account: accountScopeKey, keys: [] };
      verifiedRef.current = empty;
      setVerified(empty);
    }
    if (!accountScopeKey || !scopesRef.current) return;
    let cancelled = false;
    const requestGeneration = ++generation.current;
    const current = verifiedRef.current;
    const keys = new Set(current.account === accountScopeKey ? current.keys : []);
    const missing = chatsRef.current.filter(
      chat =>
        chat.deviceId &&
        chat.workspaceId &&
        !keys.has(miniChatIdentityKey(chat)) &&
        !scopesRef.current?.some(scope =>
          isAuthorizedRemoteScope(scope, {
            deviceId: chat.deviceId ?? null,
            workspaceId: chat.workspaceId ?? null,
          })
        )
    );
    void (async () => {
      for (const chat of missing) {
        if (cancelled || accountRef.current !== accountScopeKey) break;
        const key = miniChatIdentityKey(chat);
        try {
          const result = await queue.run(
            JSON.stringify([accountScopeKey, key, requestGeneration]),
            () =>
              cancelled || accountRef.current !== accountScopeKey
                ? Promise.resolve(null)
                : getRuntimeAPI().getChat(
                    chat.sessionId,
                    chat.agentId,
                    { includeMessages: false, includeToolExecutions: false },
                    chat.workspaceId,
                    chat.deviceId,
                    { revalidateAuthorization: true }
                  )
          );
          if (cancelled || accountRef.current !== accountScopeKey) break;
          if (!result || result.success === false) continue;
          const conversation = (result.conversation ?? result.chat) as
            | SessionConversation
            | undefined;
          const context = conversation?.sessionContext as Record<string, unknown> | undefined;
          if (
            !conversation ||
            conversation.id !== chat.sessionId ||
            conversation.agentId !== chat.agentId ||
            (context?.deviceId && context.deviceId !== chat.deviceId) ||
            (context?.workspaceId && context.workspaceId !== chat.workspaceId)
          )
            continue;
          keys.add(key);
          const next = { account: accountScopeKey, keys: [...keys] };
          verifiedRef.current = next;
          setVerified(next);
        } catch {
          // Offline, revoked or deleted chats keep their saved layout, without gaining visibility.
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [accountScopeKey, identityKey, scopeKey, refreshEpoch, queue]);

  return verified.account === accountScopeKey ? verified.keys : [];
}
