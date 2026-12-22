import type { MobileTeamExtension } from '../../../../packages/mobile-app/edition';
import { MobileTeamInvitationPage } from './MobileTeamInvitationPage';
import { usePendingTeamInvitation } from './usePendingTeamInvitation';

export default { MobileTeamInvitationPage, usePendingTeamInvitation } satisfies MobileTeamExtension;
