import type { ComponentType, ReactNode } from 'react';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import type { PublicApiRouteOutput } from '@aglit-ai/public-api-client';
import type { createDesktopPublicApiClient } from '../lib/publicApiClient';
import type { TeamMount, TeamPeopleUi } from '../management/teams/people';
import { useWebChatDockStore } from '../stores/webChatDockStore';

type Team = components['schemas']['TeamManagementTeam'];
type SessionTimes = { createdAt?: string; lastActivityAt?: string };
type SessionSource = { app?: string; platform?: string; approximateLocation?: string };
type Invitation = PublicApiRouteOutput<'/companies/me/team-invitations'>['invitations'][number];
type OwnershipRequest = Extract<PublicApiRouteOutput<'/team/owner'>, { requests: unknown }>['requests'][number];

export type TeamInvitationsState = {
  hasAccount: boolean;
  invitations: Invitation[];
  loading: boolean;
  resolved: boolean;
  error: string;
  refresh: () => Promise<unknown>;
  ownershipRequests: OwnershipRequest[];
  decideOwnership: (request: { teamId: string; requestId: string }, action: 'accept' | 'reject') => Promise<void>;
  decide: (teamId: string, action: 'accept' | 'reject') => Promise<void>;
};
export type TeamRequestEntry =
  | { kind: 'invitation'; key: string; row: Invitation }
  | { kind: 'ownership'; key: string; row: OwnershipRequest };

/** Screens that only mean something once a second person exists. Implemented in ee/packages/team-ui. */
export type TeamUiExtension = {
  InvitationPage: ComponentType<{ teamId: string }>;
  useTeamInvitations: (onAccepted?: () => void) => TeamInvitationsState;
  TeamRequestCard: ComponentType<{
    entry: TeamRequestEntry;
    invitations: TeamInvitationsState;
    /** The team or request id whose answer is being saved. */
    busy: string | null;
    disabled: boolean;
    answer: (id: string, work: () => Promise<void>, explain: (failure: unknown) => ReactNode) => Promise<void>;
    buttonClass: string;
    primaryButtonClass: string;
  }>;
  /** People invited to one chat, in its Participants tab. */
  SessionParticipantsTab: ComponentType<{
    sessionId?: string | null;
    employeeId?: string | null;
    deviceId?: string | null;
    taskId?: string | null;
  }>;
  mountInviteLink: TeamMount;
  memberSessions: (client: ReturnType<typeof createDesktopPublicApiClient>, host: HTMLElement, team: Team, signal: AbortSignal, format: {
    row: (name: string, detail: string, times: string) => HTMLElement;
    describe: (session: SessionSource) => string;
    describeTimes: (session: SessionTimes) => string;
  }) => Promise<{ summary: string; groups: HTMLElement[] }>;
  people: TeamPeopleUi;
};

// The one place in the shared UI that names ee/. Vite resolves this at build
// time: without the folder the list is empty and the UI is the core product.
const editions = import.meta.glob('../../../../ee/packages/team-ui/src/register.ts', { eager: true, import: 'default' });

export function teamUi(): TeamUiExtension | undefined {
  return Object.values(editions)[0] as TeamUiExtension | undefined;
}

/** Core has no invitations. The account check still tells Notifications whether anyone is signed in. */
function useNoInvitations(): TeamInvitationsState {
  const account = useWebChatDockStore(state => state.accountScopeKey);
  const unavailable = async () => { throw new Error('Team features are not included in this build.'); };
  return {
    hasAccount: Boolean(account), invitations: [], loading: false, resolved: Boolean(account), error: '',
    refresh: async () => {}, ownershipRequests: [], decideOwnership: unavailable, decide: unavailable,
  };
}

// The edition is fixed when the bundle is built, so the same hook runs on every render.
export function useTeamInvitations(onAccepted?: () => void): TeamInvitationsState {
  return (teamUi()?.useTeamInvitations ?? useNoInvitations)(onAccepted);
}
