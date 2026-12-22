import { Activity, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { ChatReconnectBoundary } from './ChatReconnectBoundary';

import { isCustomerHostGuestView } from '../../../api/customer-host-transport';
import { retryTransientModuleLoad } from '../../../config/stale-chunk-recovery';
import { isFloatingChatViewport } from '../../../constants/responsiveLayout';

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
import { closeMiniChat, expandMiniChat, watchExpandedChatNavigation } from './miniChatNavigation';

const loadWebChatDock = () =>
  retryTransientModuleLoad(() => import('./WebChatDock'), true).then(module => ({
    default: module.WebChatDock,
  }));

const readFloatingViewport = () => typeof window !== 'undefined' && isFloatingChatViewport(window);
const subscribeFloatingViewport = (onChange: () => void) => {
  window.addEventListener('resize', onChange);
  window.addEventListener('aglitMobileBridgeReady', onChange);
  return () => {
    window.removeEventListener('resize', onChange);
    window.removeEventListener('aglitMobileBridgeReady', onChange);
  };
};

export function UniversalChatDock({ accountScopeKey }: { accountScopeKey: string | null }) {
  const floating = useSyncExternalStore(subscribeFloatingViewport, readFloatingViewport, () => false);
  // On mobile the full-page chat owns its own authorized read. A dock that
  // cannot render should never restore saved windows or connect to their devices.
  useEffect(() => {
    if (!floating && accountScopeKey) console.info('[WebChatDock] Dock hidden', { reason: 'mobile-layout-viewport', width: window.innerWidth, height: window.innerHeight });
  }, [accountScopeKey, floating]);
  return floating ? <FloatingChatDock accountScopeKey={accountScopeKey} /> : null;
}

function FloatingChatDock({ accountScopeKey }: { accountScopeKey: string | null }) {
  const [loadAttempt, setLoadAttempt] = useState(0);
  const WebChatDock = useMemo(() => lazy(loadWebChatDock), [loadAttempt]);
  const layoutRestoring = useOpenedChatLayout(accountScopeKey);
  useEffect(() => watchExpandedChatNavigation(), []);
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
      (!routeEmployeeId || chat.employeeId === routeEmployeeId) &&
      (chat.deviceId === routeDeviceId ||
        (isCustomerHostGuestView() &&
          routeDeviceId === null &&
          routeEmployeeId !== null &&
          chat.employeeId === routeEmployeeId &&
          chat.deviceId === `agent:${routeEmployeeId}`))
  );
  const excludedIdentity = expandedChat.length === 1 ? expandedChat[0] : null;
  const { authorizedChatKeys, chatStatuses, restoring, retry } = useRestoredDockChatState(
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

  // Diagnostic for a dock that disappears at desktop width: name the state that hid it.
  const hiddenReason = !accountScopeKey || activeAccountScopeKey !== accountScopeKey
    ? 'account-scope-mismatch'
    : !isDocumentVisible
      ? null
      : dockChats.length > 0 && visibleDockChats.length === 0 && !restoring && !layoutRestoring
        ? (excludedIdentity && dockChats.length === 1 ? null : 'no-authorized-chats')
        : null;
  const savedChatCount = dockChats.length;
  const shownChatCount = visibleDockChats.length;
  useEffect(() => {
    if (hiddenReason) console.info('[WebChatDock] Dock hidden', { reason: hiddenReason, savedChats: savedChatCount, shownChats: shownChatCount, routeView });
  }, [hiddenReason, routeView, savedChatCount, shownChatCount]);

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
            savedChatStatuses={chatStatuses}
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
