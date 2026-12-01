import { Activity, lazy, Suspense, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { ChatReconnectBoundary } from './ChatReconnectBoundary';

import { isCustomerHostGuestView } from '../../../api/customer-host-transport';
import { retryTransientModuleLoad } from '../../../config/stale-chunk-recovery';

import { useOpenedChatLayout } from '../../../hooks/useOpenedChatLayout';
import { useDocumentVisibility } from '../../../hooks/useDocumentVisibility';
import { useRestoredDockChatState } from '../../../hooks/useRestoredDockChats';
import { useRemoteRouteStore } from '../../../stores/remoteRouteStore';
import {
  type MiniChatDescriptor,
  filterUniversalDockChats,
  miniChatIdentityKey,
  useWebChatDockStore,
} from '../../../stores/webChatDockStore';
import { closeMiniChat, expandMiniChat } from './miniChatNavigation';

const loadWebChatDock = () =>
  retryTransientModuleLoad(() => import('./WebChatDock'), true).then(module => ({
    default: module.WebChatDock,
  }));

export function UniversalChatDock({
  accountScopeKey,
}: {
  accountScopeKey: string | null;
}) {
  const [loadAttempt, setLoadAttempt] = useState(0);
  const WebChatDock = useMemo(() => lazy(loadWebChatDock), [loadAttempt]);
  const layoutRestoring = useOpenedChatLayout(accountScopeKey);
  const dockChats = useWebChatDockStore(state => state.chats);
  const activeAccountScopeKey = useWebChatDockStore(state => state.accountScopeKey);
  const isDocumentVisible = useDocumentVisibility();
  const presentedAccountRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (activeAccountScopeKey !== accountScopeKey) presentedAccountRef.current = null;
    else if (isDocumentVisible) presentedAccountRef.current = accountScopeKey;
  }, [accountScopeKey, activeAccountScopeKey, isDocumentVisible]);
  const remoteRouteSessionId = useRemoteRouteStore(state => state.sessionId);
  const routeView = useRemoteRouteStore(state => state.view);
  const routeDeviceId = useRemoteRouteStore(state => state.deviceId);
  const routeEmployeeId = useRemoteRouteStore(state => state.employeeId);
  const expandedChat = dockChats.filter(
    chat =>
      routeView === 'chat' &&
      chat.sessionId === remoteRouteSessionId &&
      (chat.deviceId === routeDeviceId ||
        (isCustomerHostGuestView() &&
          routeDeviceId === null &&
          routeEmployeeId !== null &&
          chat.employeeId === routeEmployeeId &&
          chat.deviceId === `agent:${routeEmployeeId}`))
  );
  const excludedIdentity = expandedChat.length === 1 ? expandedChat[0] : null;
  const { authorizedChatKeys, restoring, retry } = useRestoredDockChatState(
    dockChats,
    activeAccountScopeKey === accountScopeKey ? accountScopeKey : null,
    layoutRestoring
  );
  const visibleDockChats = useMemo(
    () => filterUniversalDockChats(dockChats, {
      excludeIdentity: excludedIdentity,
      authorizedChatKeys,
    }),
    [authorizedChatKeys, dockChats, excludedIdentity]
  );
  const handleCloseDockChat = useCallback((chat: MiniChatDescriptor) => {
    closeMiniChat(chat);
  }, []);
  const handleExpandDockChat = useCallback((chat: MiniChatDescriptor) => {
    expandMiniChat(chat);
  }, []);

  if (activeAccountScopeKey !== accountScopeKey || !accountScopeKey ||
      (!isDocumentVisible && presentedAccountRef.current !== accountScopeKey)) return null;

  return (
    <ChatReconnectBoundary
      key={accountScopeKey}
      onRetry={() => setLoadAttempt(attempt => attempt + 1)}
    >
      <Activity mode={isDocumentVisible ? 'visible' : 'hidden'}>
        <Suspense fallback={null}>
          <WebChatDock
            key={accountScopeKey}
            chats={visibleDockChats}
            reservePendingPositions={restoring || layoutRestoring || dockChats.some(chat =>
              miniChatIdentityKey(chat) !== (excludedIdentity ? miniChatIdentityKey(excludedIdentity) : null) &&
              !visibleDockChats.some(visible => miniChatIdentityKey(visible) === miniChatIdentityKey(chat)))}
            restoringSavedChats={restoring || layoutRestoring}
            onRetryRestore={retry}
            layoutChats={dockChats}
            excludedChatKey={excludedIdentity ? miniChatIdentityKey(excludedIdentity) : null}
            onClose={handleCloseDockChat}
            onExpand={handleExpandDockChat}
          />
        </Suspense>
      </Activity>
    </ChatReconnectBoundary>
  );
}
