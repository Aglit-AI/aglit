export const TRANSFERRED_COMPUTER_ENROLLMENT = '!transferred-computer';

export type TeamDefinition = {
  kind?: 'personal' | 'managed';
  /** One-time backfill from the retired owner-list catalog. */
  ownerRegistrationVersion?: 1;
  ownerUserId?: string;
  ownership?: { version: number; requestId: string; ownerEmail: string };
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

export type EnrollmentRetirementLookup = { ownerUserId: string; deviceId: string; publicKeyFingerprint: string };
export const MAX_ENROLLMENT_RETIREMENT_BATCH = 50;
