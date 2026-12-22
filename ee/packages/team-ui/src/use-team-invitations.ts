// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import type { PublicApiRouteOutput } from '@aglit-ai/public-api-client';
import { isElectronDesktopContext } from '../../../../packages/runtime-ui/src/config/electron-desktop-context';
import { createDesktopPublicApiClient, describeFailure } from '../../../../packages/runtime-ui/src/lib/publicApiClient';
import { reportLoadFailure } from '../../../../packages/runtime-ui/src/utils/failureLog';
import { useWebChatDockStore } from '../../../../packages/runtime-ui/src/stores/webChatDockStore';

import { invitationStreamEvent } from '../../../../packages/runtime-ui/src/hooks/useUserNotificationAttention';
import type { TeamInvitationsState } from '../../../../packages/runtime-ui/src/edition';
import { teamOwnershipChangedEvent } from '../../../../packages/runtime-ui/src/management/teams/ownership-events';

let lastReportedFailureAt = 0;

/** Account invitations remain available before a computer is connected. */
export function useTeamInvitations(onAccepted?: () => void): TeamInvitationsState {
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
    const ownershipKey = ['team-ownership-requests', account];
    const ownershipChanged = () => { void cache.invalidateQueries({ queryKey: ownershipKey, exact: true }); };
    window.addEventListener(invitationStreamEvent, changed);
    window.addEventListener(invitationStreamEvent, ownershipChanged);
    window.addEventListener(teamOwnershipChangedEvent, ownershipChanged);
    return () => {
      window.removeEventListener(invitationStreamEvent, changed);
      window.removeEventListener(invitationStreamEvent, ownershipChanged);
      window.removeEventListener(teamOwnershipChangedEvent, ownershipChanged);
    };
  }, [cache, account]);
  // Owner changes waiting on this person's Accept or Reject, across their teams.
  const ownership = useQuery({
    queryKey: ['team-ownership-requests', account],
    enabled: Boolean(account),
    retry: false,
    queryFn: async ({ signal }) => {
      const result = await client.invoke('/team/owner', {}, { signal });
      return ('requests' in result ? result.requests : []).filter(request => request.canRespond);
    },
  });
  const query = useQuery({
    queryKey: ['team-invitations', account],
    enabled: Boolean(account),
    retry: 1,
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
  // One line per failed load, after its retry; a refetch that fails again reports again.
  // Several components share this query, so the failure time keeps it to one line.
  useEffect(() => {
    if (!query.error || query.errorUpdatedAt === lastReportedFailureAt) return;
    lastReportedFailureAt = query.errorUpdatedAt;
    reportLoadFailure({ what: 'team-invitations', reason: describeFailure(query.error) });
  }, [query.error, query.errorUpdatedAt]);
  return {
    hasAccount: Boolean(account),
    invitations: account ? query.data ?? [] : [],
    loading: query.isFetching,
    resolved: Boolean(account) && query.isSuccess,
    error: account && query.isError ? 'Team invitations could not be loaded.' : '',
    refresh: async () => {
      // Manual refetch bypasses the enabled guard, including before sign-in.
      if (!account || useWebChatDockStore.getState().accountScopeKey !== account) return;
      void ownership.refetch({ cancelRefetch: false });
      return query.refetch({ cancelRefetch: false });
    },
    ownershipRequests: account ? ownership.data ?? [] : [],
    decideOwnership: async (request: { teamId: string; requestId: string }, action: 'accept' | 'reject') => {
      await client.invoke('/team/owner', { action, teamId: request.teamId, requestId: request.requestId });
      const queryKey = ['team-ownership-requests', account];
      await cache.cancelQueries({ queryKey, exact: true });
      cache.setQueryData<typeof ownership.data>(queryKey, current =>
        current?.filter(entry => entry.requestId !== request.requestId));
      window.dispatchEvent(new CustomEvent(teamOwnershipChangedEvent));
    },
    decide: async (teamId: string, action: 'accept' | 'reject') => {
      if (action === 'accept') {
        const invitation = query.data?.find(row => row.teamId === teamId);
        if (!invitation) throw new Error('Refresh your invitations before accepting.');
        await client.invoke('/companies/teams/:teamId/accept', { teamId, expectedRevision: invitation.revision });
      }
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
