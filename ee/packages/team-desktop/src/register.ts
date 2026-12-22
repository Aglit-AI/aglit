// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
// The desktop half of the team edition. packages/desktop-app/api/src/edition loads this file when a build contains ee/.
import { registerEdition } from '../../../../packages/edition-spi/index.js';
import type { DesktopTeamExtension } from '../../../../packages/desktop-app/api/src/edition';
import { changeChatParticipant } from './chat-participants';
import { syncTeamInviteLink } from './invite-link';
import { enrollmentPredatesRemoval, reconcileRemovedTeamMembers } from './member-removal';
import { serveTeamModelPoolDispatch } from './model-pool-host';
import { memberTeamProjectDirectory } from './project-chat-access';
import { admitRestrictedTeamReadToolRequest } from './restricted-tool-request';
import { isAuthorizedSimulatorViewer, isDesktopWebRtcRequest, isSharedSimulator, sharedSimulatorDeviceIds } from './shared-simulator';
import { loadCurrentSquadRoster } from './squad-roster';

const desktop: DesktopTeamExtension = {
  syncTeamInviteLink,
  enrollmentPredatesRemoval,
  reconcileRemovedTeamMembers,
  serveTeamModelPoolDispatch,
  memberTeamProjectDirectory,
  admitRestrictedTeamReadToolRequest,
  simulators: { isAuthorizedViewer: isAuthorizedSimulatorViewer, isStreamRequest: isDesktopWebRtcRequest,
    isShared: isSharedSimulator, sharedDeviceIds: sharedSimulatorDeviceIds },
  loadCurrentSquadRoster,
  changeChatParticipant,
};
registerEdition({ extensions: { desktop } });
