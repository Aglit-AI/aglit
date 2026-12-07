import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import type { PublicApiRouteOutput } from '@aglit-ai/public-api-client';
import { isElectronDesktopContext } from '../config/electron-desktop-context';
import { createDesktopPublicApiClient } from '../lib/publicApiClient';
import { useWebChatDockStore } from '../stores/webChatDockStore';

import { invitationStreamEvent } from './useUserNotificationAttention';

/** Account invitations remain available before a computer is connected. */
export function useTeamInvitations(onAccepted?: () => void) {
  const account = useWebChatDockStore(state => state.accountScopeKey);
  const client = useMemo(() => createDesktopPublicApiClient(), [account]);
  const cache = useQueryClient();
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
    queryFn: async ({ signal }) => {
      const desktop = isElectronDesktopContext() ? window.electronAPI : undefined;
      signal.throwIfAborted();
      const result: PublicApiRouteOutput<'/companies/me/team-invitations'> = desktop?.invoke
        ? await desktop.invoke('api', { method: 'GET', path: '/oauth/team-invitations' })
        : await client.invoke('/companies/me/team-invitations', {}, { signal });
      signal.throwIfAborted();
      return result.invitations.filter(invitation => invitation.status === 'pending');
    },
  });
  return {
    invitations: account ? query.data ?? [] : [],
    loading: query.isFetching,
    resolved: Boolean(account) && query.isSuccess,
    error: query.isError ? 'Team invitations could not be loaded.' : '',
    refresh: query.refetch,
    decide: async (teamId: string, action: 'accept' | 'reject') => {
      if (action === 'accept') await client.invoke('/companies/teams/:teamId/accept', { teamId });
      else await client.invoke('/companies/teams/:teamId/reject', { teamId });
      const queryKey = ['team-invitations', account];
      await cache.cancelQueries({ queryKey, exact: true });
      cache.setQueryData<typeof query.data>(queryKey, (current) =>
        current?.filter(invitation => invitation.teamId !== teamId));
      if (action === 'accept') onAccepted?.();
      void cache.invalidateQueries({ queryKey, exact: true });
    },
  };
}
