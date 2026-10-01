import type { EmployeeDeviceAssignment } from '@aglit-ai/types/device-registration';
import type {
  AgentConfig,
  WorkspaceModelConfig,
  AglitWidgetDefinition,
  BrowserProfile,
  CreateTaskRequest,
  CustomToolRecordDef,
  DesktopAppProfile,
  TerminalProfile,
  WorkspaceToolHint,
  WorkspaceEmployeeTeam,
} from '@aglit-ai/types';

export interface AglitTaskTemplate {
  id: string;
  runMode: 'on_demand' | 'scheduled';
  /** Restrict installation to the code-owned team's assigned manager device. */
  installOnManager?: { teamId: string; agentId: string };
  task: CreateTaskRequest;
}

export interface AglitRepoResources {
  /** Team display membership; authorization remains in deviceAssignments. */
  retiredEmployeeDeviceIds?: string[];
  employeeTeams?: WorkspaceEmployeeTeam[];
  toolHints?: WorkspaceToolHint[];

  /** Independent employee roster; assignments cannot define roster completeness. */
  employeeIds?: string[];
  /** Package task identities retired without deleting their persisted history. */
  retiredTaskIds?: string[];
  /** Code-owned device assignments; primary laptops are mandatory when registering employees. */
  deviceAssignments?: EmployeeDeviceAssignment[];
  agents: AgentConfig[];
  tasks: AglitTaskTemplate[];
  customTools: CustomToolRecordDef[];
  /** Code-owned facts inherited by every employee in this workspace. */
  workspaceMemories?: Array<{ id: string; content: string }>;
  skills: Array<{
    id: string;
    name: string;
    description: string;
    kind: 'general' | 'website' | 'app';
    tags?: readonly string[];
    content: string;
    actions?: ReadonlyArray<{
      id: string;
      name: string;
      description: string;
      content: string;
      tags?: readonly string[];
    }>;
    agentIds?: string[];
  }>;
  widgets: AglitWidgetDefinition[];
  browserProfiles: BrowserProfile[];
  containerProfiles: TerminalProfile[];
  desktopAppProfiles: DesktopAppProfile[];
}

export interface AglitRepoPackageManifest {
  workspaceId: string;
  slug: string;
  displayName: string;
  taskIdPrefix?: string;
  companyId: string;
  companyName: string;
  companyLogoUrl: string;
  primaryAssistantAgentId: string;
  primaryAssistantName: string;
  primaryAssistantShortDescription?: string;
  runtime?: { models?: WorkspaceModelConfig };
  resources: AglitRepoResources;
}
