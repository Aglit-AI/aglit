import { lazy, Suspense, useCallback, useMemo } from 'react';

import { isCustomerHostGuestView } from '../../../api/customer-host-transport';

import { useOpenedChatLayout } from '../../../hooks/useOpenedChatLayout';
import { useRecentChatFilters } from '../../../hooks/useRecentChatFilters';
import { useRestoredDockChatState } from '../../../hooks/useRestoredDockChats';
import { useRemoteBootstrapStore } from '../../../stores/remoteBootstrapStore';
import { useRemoteRouteStore } from '../../../stores/remoteRouteStore';
import {
  type MiniChatDescriptor,
  filterDockChatsForEmployee,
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
  const account = useRemoteBootstrapStore(state => state.remoteAccountLabel);
  const { filters } = useRecentChatFilters(account);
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
  const { authorizedChatKeys, restoring } = useRestoredDockChatState(
    dockChats,
    activeAccountScopeKey === accountScopeKey ? accountScopeKey : null,
    authorizedScopes,
    layoutRestoring
  );
  const visibleDockChats = useMemo(
    () => {
      const authorizedChats = filterUniversalDockChats(dockChats, {
        excludeIdentity: excludedIdentity,
        authorizedScopes,
        authorizedChatKeys,
      });
      return filters.employee === 'selected'
        ? filterDockChatsForEmployee(authorizedChats, {
            deviceId: routeDeviceId,
          })
        : authorizedChats;
    },
    [
      authorizedScopes,
      authorizedChatKeys,
      dockChats,
      excludedIdentity,
      filters.employee,
      routeDeviceId,
    ]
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
      reservePendingPositions={restoring || layoutRestoring}
      layoutChats={dockChats.filter(chat => chat.openReason !== 'restored' ||
        authorizedChatKeys.includes(miniChatIdentityKey(chat)))}
      excludedChatKey={excludedIdentity ? miniChatIdentityKey(excludedIdentity) : null}
      onClose={handleCloseDockChat}
      onExpand={handleExpandDockChat}
    /></Suspense>
  );
}
