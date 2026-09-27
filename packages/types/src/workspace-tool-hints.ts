/** Code-owned guidance, never an authorization or deployment grant. */
export type WorkspaceToolHint = {
  id: string;
  teamId?: string;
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
