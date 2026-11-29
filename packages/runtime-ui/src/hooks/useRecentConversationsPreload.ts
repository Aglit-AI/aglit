import { isCustomerHostGuestView } from '../api/customer-host-transport';
import { useEffect } from 'react';
import { getRemoteRuntime } from '../config/remote-runtime';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { useSessionHistoryStore } from '../stores/sessionHistoryStore';
import { useRecentChatFilters } from './useRecentChatFilters';
import { readLegacyStarChoices } from './useChatStars';
import { RECENT_CONVERSATIONS_PAGE_SIZE } from './useRecentConversationsScroll';

/** Warm the same request the header's unopened Recent Chats panel uses. */
export function useRecentConversationsPreload(enabled: boolean, selectedEmployeeDeviceId?: string) {
  const account = useRemoteBootstrapStore(state => state.remoteAccountLabel);
  const scopeDeviceId = useRemoteScopeStore(state => state.deviceId);
  const routeDeviceId = useRemoteRouteStore(state => state.deviceId);
  const loadRecentConversations = useSessionHistoryStore(state => state.loadRecentConversations);
  const { filters } = useRecentChatFilters(account);
  const remote = getRemoteRuntime().enabled && !isCustomerHostGuestView();
  const deviceId = remote && filters.employee === 'selected'
    ? selectedEmployeeDeviceId?.trim() || scopeDeviceId || routeDeviceId
    : null;

  useEffect(() => {
    const viewerEmail = account?.trim().toLowerCase();
    if (enabled && remote && viewerEmail?.includes('@')) void readLegacyStarChoices(viewerEmail);
  }, [account, enabled, remote]);

  useEffect(() => {
    if (!enabled || (remote && (!account || (filters.employee === 'selected' && !deviceId)))) return;
    // The store owns cache reuse, in-flight dedupe and stale-scope rejection.
    // No force refresh or retry timer; opening the panel reuses this first page.
    void loadRecentConversations(RECENT_CONVERSATIONS_PAGE_SIZE, undefined, 0, {
      ...(deviceId ? { employeeScope: { deviceId } } : {}),
    });
  }, [account, deviceId, enabled, filters.employee, loadRecentConversations, remote]);
}
