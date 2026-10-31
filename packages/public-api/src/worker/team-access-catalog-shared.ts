export type TeamDefinition = {
  ownerUserId?: string;
  teamId: string;
  teamName: string;
  companyId: string;
  workspaceId: string;
  workspaceName: string;
  managerName: string;
  managerDeviceId?: string;
  managerAgentId?: string;
  deviceNames?: Record<string, string>;
  deviceAgentIds?: Record<string, string>;
  managerEmail: string;
  managerMailboxEmail?: string;
  isDemo?: boolean;
  deviceIds: string[];
  initialAdmins: string[];
};
