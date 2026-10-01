/** Code-owned guidance, never an authorization or deployment grant. */
export type WorkspaceToolHint = {
  id: string;
  teamId?: string;
  /** Selected from code-owned reporting relationships, never a claimed display name. */
  audience?: 'manager' | 'employee';
  toolId: string;
  actions: string[];
  text: string;
};

export type WorkspaceEmployeeTeam = {
  id: string;
  name: string;
  managerDeviceId: string;
  icDeviceIds: string[];
  /** Public task ticket namespace for this team within a shared workspace. */
  taskIdPrefix?: string;
};
