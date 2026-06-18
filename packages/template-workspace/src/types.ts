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

export interface AglitWebsiteBrandingBackground {
  path: string;
  sourceUrl?: string;
}

export interface AglitWebsiteBrandingFont {
  family: string;
  weight?: string;
  style?: string;
  path: string;
  sourceUrl?: string;
}

export interface AglitWebsiteBranding {
  capturedAt?: string;
  sourcePageUrl?: string;
  background?: AglitWebsiteBrandingBackground;
  fonts?: AglitWebsiteBrandingFont[];
}

export interface AglitRepoSkill {
  id?: string;
  [key: string]: unknown;
}

export type AglitWorkspaceDefaultStreamType =
  | 'desktop'
  | 'mobile-app'
  | 'web-app'
  | 'browser'
  | 'terminal'
  | 'terminal-log';
export type AglitWorkspaceDefaultStreamMode = 'thumbnail-warm' | 'tab-warm' | 'lazy';
export type AglitWorkspaceStreamLayout = 'focused' | 'side' | 'hidden';

export interface AglitWorkspaceStartScript {
  id: string;
  displayName: string;
  command?: string;
  macCommand?: string;
  windowsCommand?: string;
  linuxCommand?: string;
  cwd?: string;
  macCwd?: string;
  windowsCwd?: string;
  linuxCwd?: string;
  runPolicy?: 'once-per-session' | 'ensure-running' | 'manual';
  ptyId?: string;
  processId?: string;
  healthCheckUrl?: string;
  healthCheckCommand?: string;
  macHealthCheckCommand?: string;
  windowsHealthCheckCommand?: string;
  linuxHealthCheckCommand?: string;
  description?: string;
}

export interface AglitWorkspaceStreamBase {
  id: string;
  displayName: string;
  alias?: string;
  type: AglitWorkspaceDefaultStreamType;
  mode?: AglitWorkspaceDefaultStreamMode;
  layout?: AglitWorkspaceStreamLayout;
  target?: string;
  appId?: string;
  website?: string;
  url?: string;
  startScriptId?: string;
  runPolicy?: 'once-per-session' | 'ensure-running' | 'manual';
  ptyId?: string;
  processId?: string;
  sourceProcessId?: string;
  logPath?: string;
  description?: string;
}

export interface AglitWorkspaceDefaultStream extends AglitWorkspaceStreamBase {
  mode: AglitWorkspaceDefaultStreamMode;
}

export interface AglitWorkspaceStartStream extends AglitWorkspaceStreamBase {
  startScript?: AglitWorkspaceStartScript | string;
  healthCheckUrl?: string;
  healthCheckCommand?: string;
  macHealthCheckCommand?: string;
  windowsHealthCheckCommand?: string;
  linuxHealthCheckCommand?: string;
  heartbeatIntervalMs?: number;
}

export interface AglitWorkspaceResourcePolicy {
  maxConcurrentLiveStreams?: number;
  keepLastFrameThumbnails?: boolean;
  lazyStartMobileSimulator?: boolean;
  shutdownMobileSimulatorWhenIdle?: boolean;
  simulatorIdleTimeoutMs?: number;
}

export interface AglitWorkspaceRuntimeConfig {
  defaultFocusedStreamId?: string;
  startScripts?: AglitWorkspaceStartScript[];
  startStreams?: AglitWorkspaceStartStream[];
  defaultStreams?: AglitWorkspaceDefaultStream[];
  resourcePolicy?: AglitWorkspaceResourcePolicy;
}

export interface AglitRepoResources {
  agents: AgentConfig[];
  tasks: AglitTaskTemplate[];
  customTools: CustomToolRecordDef[];
  agentOverrides?: AglitAgentOverride[];
  widgets?: AglitWidgetDefinition[];
  skills?: AglitRepoSkill[];
  browserProfiles: BrowserProfile[];
  containerProfiles: TerminalProfile[];
  desktopAppProfiles: DesktopAppProfile[];
}

export interface AglitRepoPackageManifest {
  workspaceId?: string;
  slug: string;
  displayName: string;
  taskIdPrefix?: string;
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
  websiteBranding?: AglitWebsiteBranding;
  runtime?: AglitWorkspaceRuntimeConfig;
  conventions: AglitRepoConventions;
  resources: AglitRepoResources;
}
