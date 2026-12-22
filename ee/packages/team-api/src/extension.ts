// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
// The team features of the Public API, handed to the core through @aglit-ai/edition-spi.
// Register this before the core Worker is evaluated (see register-edition.ts).
import type { PublicApiTeamExtension } from '../../../../packages/public-api/src/worker/team-extension';
import { commonDeviceTeam } from '../../../../packages/public-api/src/worker/remote-access/team-device-access';
import { companyRoutes } from './companies/routes';
import { dispatchToPoolDevice, resolveTeamPoolAccess } from './models/team-pool';
import { acceptedMember } from './notifications';
import { commitOwnership, invitationId } from './ownership/directory';
import { invitationPage } from './people/invitation-page';
import { invitationRoutes } from './people/invitations';
import { changePerson, enrolledByMember, managementRoutes, teamDetails } from './people/management';
import { applyPeopleOperation } from './people/operations';
import { auditedActions, begin, committed, guard, prepare } from './people/transaction';
import { allowsRestrictedTeamRoute } from './relay/restricted-routes';
import { requestTeamAccess } from './relay/team-access';
import { squadCreationProofPayload } from './squads/creation-proof';
import { permitsSquadDelivery, resolveSquadCreationScope, rosterRequest } from './squads/squads';

export const publicApiTeamExtension: PublicApiTeamExtension = {
  people: { audited: auditedActions, apply: applyPeopleOperation, guard, prepare, begin, committed },
  directory: { invitationId, commitOwnership },
  routes: { management: managementRoutes, teamAccess: invitationRoutes, companies: companyRoutes, invitationPage, changePerson },
  management: { details: teamDetails, enrolledByMember },
  // Teammates sign in with their own accounts, so their computers have different owners.
  relay: { requestTeamAccess, allowsRestrictedRoute: allowsRestrictedTeamRoute, teammateDeviceTeam: commonDeviceTeam },
  squads: { creationScope: resolveSquadCreationScope, creationProofPayload: squadCreationProofPayload, rosterRequest,
    permitsDelivery: permitsSquadDelivery },
  notifications: { acceptedMember },
  models: { teamPool: resolveTeamPoolAccess, dispatch: dispatchToPoolDevice },
};
