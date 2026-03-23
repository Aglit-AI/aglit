import type {
  AgentConfig,
  AglitWidgetDefinition,
  BrowserProfile,
  CreateTaskRequest,
  CustomToolRecordDef,
  DesktopAppProfile,
  TerminalProfile,
} from '@aglit-ai/types';

export type AglitTaskRunMode = 'on_demand' | 'scheduled';

export interface AglitTaskTemplate {
  id: string;
  runMode: AglitTaskRunMode;
  task: CreateTaskRequest;
}

export interface AglitRepoConventions {
  packageSlug: string;
  packageDisplayName: string;
  requiredFolders: string[];
  namingRules: string[];
  securityRules: string[];
  taskRules: string[];
}

export interface AglitAgentOverride {
  agentId: string;
  systemPromptAppend: string;
}

export interface AglitRepoResources {
  agents: AgentConfig[];
  tasks: AglitTaskTemplate[];
  customTools: CustomToolRecordDef[];
  agentOverrides?: AglitAgentOverride[];
  widgets?: AglitWidgetDefinition[];
  browserProfiles: BrowserProfile[];
  containerProfiles: TerminalProfile[];
  desktopAppProfiles: DesktopAppProfile[];
}

export interface AglitRepoPackageManifest {
  slug: string;
  displayName: string;
  companyId: string;
  companyName: string;
  remoteAccessAllowedEmailPatterns?: string[];
  primaryAssistantAgentId: string;
  primaryAssistantName: string;
  primaryAssistantShortDescription?: string;
  primaryAssistantExamplePhrases?: string[];
  organizationId?: string;
  organizationName?: string;
  teamId?: string;
  teamName?: string;
  companyLogoUrl?: string;
  conventions: AglitRepoConventions;
  resources: AglitRepoResources;
}
