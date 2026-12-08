export const TRANSFERRED_COMPUTER_ENROLLMENT = '!transferred-computer';

export type TeamDefinition = {
  kind?: 'personal' | 'managed';
  /** One-time backfill from the retired owner-list catalog. */
  ownerRegistrationVersion?: 1;
  ownerUserId?: string;
  ownership?: { version: number; requestId: string; ownerEmail: string };
  /** Computers still enrolled by an earlier owner. An owner change keeps each enrollment as it is. */
  enrollmentOwners?: Record<string, string>;
  teamId: string;
  teamName: string;
  companyId: string;
  managerName: string;
  managerDeviceId?: string;
  managerEmployeeId?: string;
  deviceNames?: Record<string, string>;
  deviceEmployeeIds?: Record<string, string>;
  managerEmail: string;
  managerMailboxEmail?: string;
  isDemo?: boolean;
  deviceIds: string[];
  initialAdmins: string[];
};

/** The account whose enrollment a team computer must hold: the team owner, or the account that
 * enrolled it before an owner change. */
export const teamEnrollmentOwner = (team: Pick<TeamDefinition, 'ownerUserId' | 'enrollmentOwners'>, deviceId: string) =>
  (team.enrollmentOwners && Object.hasOwn(team.enrollmentOwners, deviceId) ? team.enrollmentOwners[deviceId] : undefined) ??
    team.ownerUserId;

export type EnrollmentIdentityLookup = { ownerUserId: string; deviceId: string; publicKeyFingerprint: string };
export const MAX_ENROLLMENT_CHECK_BATCH = 50;
