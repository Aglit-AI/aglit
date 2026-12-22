import type { ComponentType } from 'react';
import type { PublicApiSchema } from '@aglit-ai/types';
import type { createMobilePublicApiClient } from '../lib/publicApiClient';

export type PendingTeamInvitation = { teamId: string | null; ready: boolean; clear: () => void };
/** Joining someone else's team. Implemented in ee/packages/team-mobile. */
export type MobileTeamExtension = {
  usePendingTeamInvitation: () => PendingTeamInvitation;
  MobileTeamInvitationPage: ComponentType<{
    teamId: string;
    email: string | null;
    client: ReturnType<typeof createMobilePublicApiClient>;
    onSignIn: () => void;
    onDecline: () => void;
    onContinue: (invitation: PublicApiSchema.components['schemas']['PublicApiTeamInvitation']) => Promise<void>;
  }>;
};

let team: MobileTeamExtension | undefined;
// The one place in the phone app that names ee/. Metro treats a require inside
// try as optional, so an app built without the folder is the core product.
try { team = require('../../../ee/packages/team-mobile/src/register').default; }
catch { team = undefined; }

const none: PendingTeamInvitation = { teamId: null, ready: true, clear: () => {} };
export const usePendingTeamInvitation = team?.usePendingTeamInvitation ?? (() => none);
export const MobileTeamInvitationPage = team?.MobileTeamInvitationPage;
