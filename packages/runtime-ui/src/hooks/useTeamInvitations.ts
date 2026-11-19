import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { createDesktopPublicApiClient } from '../lib/publicApiClient';
import { useWebChatDockStore } from '../stores/webChatDockStore';

/** Account invitations remain available before a computer is connected. */
export function useTeamInvitations() {
  const account = useWebChatDockStore(state => state.accountScopeKey);
  const client = useMemo(() => createDesktopPublicApiClient(), [account]);
  const query = useQuery({
    queryKey: ['team-invitations', account],
    enabled: Boolean(account),
    retry: false,
    refetchInterval: 30_000,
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
