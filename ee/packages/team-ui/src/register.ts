// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import type { TeamUiExtension } from '../../../../packages/runtime-ui/src/edition';
import { mountTeamInviteLink } from './invite-link';
import { memberSessions } from './member-sessions';
import { SessionParticipantsTab } from './SessionParticipantsTab';
import { TeamRequestCard } from './TeamRequestCard';
import { leaveButton } from './teams-dialog/leave';
import { members } from './teams-dialog/members';
import { ownershipPrompt } from './teams-dialog/ownership';
import { squads } from './teams-dialog/squads';
import { useTeamInvitations } from './use-team-invitations';

export default {
  useTeamInvitations,
  TeamRequestCard,
  SessionParticipantsTab,
  mountInviteLink: mountTeamInviteLink,
  memberSessions,
  people: { ownershipPrompt, squads, members, leaveButton },
} satisfies TeamUiExtension;
