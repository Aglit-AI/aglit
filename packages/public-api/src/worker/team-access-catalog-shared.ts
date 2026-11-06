export type TeamDefinition = {
  kind?: 'personal' | 'managed';
  /** One-time backfill from the retired owner-list catalog. */
  ownerRegistrationVersion?: 1;
  ownerUserId?: string;
  teamId: string;
  teamName: string;
  companyId: string;
  workspaceId: string;
  workspaceName: string;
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
