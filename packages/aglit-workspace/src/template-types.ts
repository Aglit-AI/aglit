import type { EmployeeDeviceAssignment } from '@aglit-ai/types/device-registration';
import type {
  AgentConfig,
  AglitWidgetDefinition,
  BrowserProfile,
  CustomToolRecordDef,
  DesktopAppProfile,
  TerminalProfile,
} from '@aglit-ai/types';

export interface AglitRepoResources {
  /** Code-owned device assignments; primary laptops are mandatory when registering employees. */
  deviceAssignments?: EmployeeDeviceAssignment[];
  agents: AgentConfig[];
  tasks: [];
  customTools: CustomToolRecordDef[];
  widgets: AglitWidgetDefinition[];
  browserProfiles: BrowserProfile[];
  containerProfiles: TerminalProfile[];
  desktopAppProfiles: DesktopAppProfile[];
}

export interface AglitRepoPackageManifest {
  workspaceId: string;
  slug: string;
  displayName: string;
  taskIdPrefix: string;
  companyId: string;
  companyName: string;
  companyLogoUrl: string;
  primaryAssistantAgentId: string;
  primaryAssistantName: string;
  primaryAssistantShortDescription?: string;
  resources: AglitRepoResources;
}
