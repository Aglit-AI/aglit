import { lazy, Suspense, useCallback, useMemo } from 'react';

import { isCustomerHostGuestView } from '../../../api/customer-host-transport';

import { useOpenedChatLayout } from '../../../hooks/useOpenedChatLayout';
import { useRestoredDockChatState } from '../../../hooks/useRestoredDockChats';
import { useRemoteRouteStore } from '../../../stores/remoteRouteStore';
import {
  type MiniChatDescriptor,
  filterUniversalDockChats,
  miniChatIdentityKey,
  useWebChatDockStore,
} from '../../../stores/webChatDockStore';
import type { AuthorizedRemoteScope } from '../../../utils/remoteBootstrapFailurePolicy';
import { closeMiniChat, expandMiniChat } from './miniChatNavigation';

const WebChatDock = lazy(() => import('./WebChatDock').then(module => ({ default: module.WebChatDock })));

export function UniversalChatDock({
  authorizedScopes,
  accountScopeKey,
}: {
  authorizedScopes?: AuthorizedRemoteScope[];
  accountScopeKey: string | null;
}) {
  const layoutRestoring = useOpenedChatLayout(accountScopeKey);
  const dockChats = useWebChatDockStore(state => state.chats);
  const activeAccountScopeKey = useWebChatDockStore(state => state.accountScopeKey);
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
    authorizedScopes,
    layoutRestoring
  );
  const visibleDockChats = useMemo(
    () => filterUniversalDockChats(dockChats, {
      excludeIdentity: excludedIdentity,
      authorizedScopes,
      authorizedChatKeys,
    }),
    [authorizedScopes, authorizedChatKeys, dockChats, excludedIdentity]
  );
  const handleCloseDockChat = useCallback((chat: MiniChatDescriptor) => {
    closeMiniChat(chat);
  }, []);
  const handleExpandDockChat = useCallback((chat: MiniChatDescriptor) => {
    expandMiniChat(chat);
  }, []);

  if (activeAccountScopeKey !== accountScopeKey || dockChats.length === 0) return null;

  return (
    <Suspense fallback={null}><WebChatDock
      key={accountScopeKey ?? 'unscoped'}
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
    /></Suspense>
  );
}
