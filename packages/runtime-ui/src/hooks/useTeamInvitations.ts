import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { createDesktopPublicApiClient } from '../lib/publicApiClient';
import { useWebChatDockStore } from '../stores/webChatDockStore';

import { hasInvitationStream, invitationStreamEvent } from './useUserNotificationAttention';

const subscribe = (notify: () => void) => {
  window.addEventListener(invitationStreamEvent, notify);
  return () => window.removeEventListener(invitationStreamEvent, notify);
};

/** Account invitations remain available before a computer is connected. */
export function useTeamInvitations() {
  const account = useWebChatDockStore(state => state.accountScopeKey);
  const client = useMemo(() => createDesktopPublicApiClient(), [account]);
  const cache = useQueryClient();
  const connected = useSyncExternalStore(subscribe, () => hasInvitationStream(account), () => false);
  useEffect(() => {
    if (!account) return;
    const queryKey = ['team-invitations', account];
    const changed = async (event: Event) => {
      if ((event as CustomEvent).detail !== account) return;
      await cache.cancelQueries({ queryKey, exact: true });
      void cache.invalidateQueries({ queryKey, exact: true });
    };
    window.addEventListener(invitationStreamEvent, changed);
    return () => window.removeEventListener(invitationStreamEvent, changed);
  }, [cache, account]);
  const query = useQuery({
    queryKey: ['team-invitations', account],
    enabled: Boolean(account),
    retry: false,
    refetchInterval: connected ? false : 30_000,
    queryFn: async ({ signal }) => {
      const result = await client.invoke('/companies/me/team-invitations', {}, { signal });
      return result.invitations.filter(invitation => invitation.status === 'pending');
    },
  });
  return {
    invitations: account ? query.data ?? [] : [],
    loading: query.isFetching,
    error: query.isError ? 'Team invitations could not be loaded.' : '',
    refresh: query.refetch,
    decide: async (teamId: string, action: 'accept' | 'reject') => {
      if (action === 'accept') await client.invoke('/companies/teams/:teamId/accept', { teamId });
      else await client.invoke('/companies/teams/:teamId/reject', { teamId });
      await query.refetch();
    },
  };
}
