import { isCustomerHostGuestView } from '../api/customer-host-transport';
import { useEffect } from 'react';
import { isRemoteAccessAuthReady } from '../config/api';
import { getRemoteRuntime } from '../config/remote-runtime';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { useSessionHistoryStore } from '../stores/sessionHistoryStore';
import { useRecentChatFilters } from './useRecentChatFilters';
import { RECENT_CONVERSATIONS_PAGE_SIZE } from './useRecentConversationsScroll';

/** Warm the same request the header's unopened Recent Chats panel uses. */
export function useRecentConversationsPreload(enabled: boolean, selectedEmployeeDeviceId?: string) {
  const account = useRemoteBootstrapStore(state => state.remoteAccountLabel);
  const accountAuthReady = useRemoteBootstrapStore(
    state => state.remoteAuthenticated && state.remoteAuthResolved
  );
  const runtimeAuthReady = useRemoteBootstrapStore(state => state.remoteRuntimeAuthReady);
  const devices = useRemoteBootstrapStore(state => state.remoteHeaderDevices);
  const scopeAuthReady = useRemoteScopeStore(state => state.authReady);
  const scopeDeviceId = useRemoteScopeStore(state => state.deviceId);
  const routeDeviceId = useRemoteRouteStore(state => state.deviceId);
  const loadRecentConversations = useSessionHistoryStore(state => state.loadRecentConversations);
  const { filters } = useRecentChatFilters(account);
  const remote = getRemoteRuntime().enabled && !isCustomerHostGuestView();
  const deviceId = selectedEmployeeDeviceId?.trim() || scopeDeviceId || routeDeviceId;
  const selectedOnly = filters.employee === 'selected';

  useEffect(() => {
    if (
      !enabled ||
      (remote &&
        (!accountAuthReady ||
          !account?.trim() ||
          !(scopeAuthReady || runtimeAuthReady || isRemoteAccessAuthReady()) ||
          (selectedOnly && !deviceId)))
    )
      return;
    // The store owns cache reuse, in-flight dedupe and stale-scope rejection.
    // No force refresh or retry timer; opening the panel reuses this first page.
    void loadRecentConversations(RECENT_CONVERSATIONS_PAGE_SIZE, undefined, 0, {
      ...(remote && selectedOnly && deviceId ? { employeeScope: { deviceId } } : {}),
    });
  }, [
    account,
    accountAuthReady,
    deviceId,
    devices,
    enabled,
    loadRecentConversations,
    remote,
    runtimeAuthReady,
    scopeAuthReady,
    selectedOnly,
  ]);
}
