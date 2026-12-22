// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import type { MobileTeamExtension } from '../../../../packages/mobile-app/edition';
import { MobileTeamInvitationPage } from './MobileTeamInvitationPage';
import { usePendingTeamInvitation } from './usePendingTeamInvitation';

export default { MobileTeamInvitationPage, usePendingTeamInvitation } satisfies MobileTeamExtension;
