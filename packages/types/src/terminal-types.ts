import { Provider } from './provider-types';

/**
 * Terminal Types
 * TypeScript interfaces for terminal profiles and access controls
 */

// Terminal security configuration interface shared across apps
export interface TerminalPortMapping {
  hostPort: number;
  containerPort: number;
  protocol?: 'tcp' | 'udp';
}

export interface TerminalSecuritySettings {
  workingDirectory?: string;
  executionMode?: 'container' | 'unrestricted';
  containerRuntime?: 'podman' | 'docker';
  allowedReadDirectories?: string[];
  allowedWriteDirectories?: string[];
  allowedCommands?: string[];
  environmentVariables?: Record<string, string>;
  shell?: string;
  timeoutSeconds?: number;
  maxProcesses?: number;
  primaryProvider?: Provider | 'default';
  portMappings?: TerminalPortMapping[];
  networkAccess?: 'proxy' | 'host' | 'none';
}

// Legacy alias retained for backwards compatibility
export type TerminalSandboxSettings = Pick<
  TerminalSecuritySettings,
  'allowedReadDirectories' | 'allowedWriteDirectories' | 'allowedCommands' | 'containerRuntime'
>;

export interface TerminalProfileMetadata {
  managed?: boolean;
  slug?: string;
  categories?: string[];
}

// Terminal Profile interface
export interface TerminalProfile {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  lastUsed?: string;
  isActive?: boolean;
  settings?: {
    securitySettings?: TerminalSecuritySettings;
    sandbox?: TerminalSandboxSettings;
    shellPreferences?: {
      preferredShell?: string; // 'bash', 'zsh', 'sh'
      promptCustomization?: string;
      initCommands?: string[]; // Commands to run on session start
    };
    llmProvider?: {
      provider: Provider | 'default'; // LLM provider for file analysis and coding
      model?: string; // Model name (e.g., 'claude-3-sonnet', 'gpt-4')
      temperature?: number; // Temperature for analysis tasks
      maxTokens?: number; // Max tokens for responses
    };
    metadata?: TerminalProfileMetadata;
    [key: string]: any;
  };
  /**
   * Tracks the source if this profile was imported.
   * When present, indicates the profile was imported from an external source.
   */
  importSource?: {
    /** Original resource ID from the source archive */
    agentId: string;
    /** ISO timestamp when the profile was imported */
    importedAt: string;
    /** Original URL from which the archive was imported */
    sourceUrl?: string;
  };
}

// Terminal session information
export interface TerminalSession {
  id: string;
  profileId: string;
  pid?: number;
  workingDirectory: string;
  isActive: boolean;
  createdAt: string;
  lastActivity?: string;
  environment?: Record<string, string>;
}

// Terminal command execution request
export interface TerminalCommandRequest {
  command: string;
  workingDirectory?: string;
  profileId?: string;
  sessionId?: string;
  timeout?: number;
  environmentVariables?: Record<string, string>;
}

// Terminal command execution result
export interface TerminalCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  executionTime: number;
  workingDirectory: string;
  command: string;
  profileId?: string;
  sessionId?: string;
  isError: boolean;
}

// Security validation result
export interface TerminalSecurityValidation {
  isAllowed: boolean;
  reason?: string;
  blockedBy?: 'directory' | 'command' | 'environment' | 'shell_feature' | 'root_access';
  suggestion?: string;
}

// Terminal profile creation request
export interface CreateTerminalProfileRequest {
  name: string;
  description?: string;
  settings?: TerminalProfile['settings'];
}

// Terminal profile update request
export interface UpdateTerminalProfileRequest {
  name?: string;
  description?: string;
  settings?: TerminalProfile['settings'];
}

// API response types
export interface ListTerminalProfilesResponse {
  profiles: TerminalProfile[];
  totalCount: number;
}

export interface CreateTerminalProfileResponse {
  profile: TerminalProfile;
  message: string;
}

export interface LaunchTerminalSessionResponse {
  session: TerminalSession;
  message: string;
}

export interface CloseTerminalSessionResponse {
  sessionId: string;
  message: string;
}

export interface TerminalProfileLaunchStreamInfo {
  sessionId?: string;
  streamId?: string;
  windowId?: string;
}

export interface TerminalProfileLaunchSession extends TerminalProfileLaunchStreamInfo {
  agentId?: string;
  createdAt?: string;
  workingDirectory?: string;
  shell?: string;
}

export interface TerminalProfileLaunchStats {
  sessionId?: string;
  windowId?: string;
  agentId?: string;
  executionMode?: 'container' | 'unrestricted';
  createdAt?: string | Date;
  lastActivity?: string | Date;
  isActive?: boolean;
  workingDirectory?: string;
  shell?: string;
  commandCount?: number;
  successfulCommands?: number;
  failedCommands?: number;
  hasContainer?: boolean;
}

export interface TerminalProfileLaunchResponse {
  success: boolean;
  profile?: Pick<TerminalProfile, 'id' | 'name' | 'description'>;
  session?: TerminalProfileLaunchSession;
  securitySettings?: {
    executionMode?: 'container' | 'unrestricted';
    allowedCommands?: string[] | null;
    allowedReadDirectories?: string[] | null;
    allowedWriteDirectories?: string[] | null;
    environmentVariables?: Record<string, string>;
    hasRestrictions?: boolean;
  };
  execution?: {
    command?: string;
    scheduled?: boolean;
    mode?: 'container' | 'unrestricted';
  };
  stats?: TerminalProfileLaunchStats | null;
  stream?: TerminalProfileLaunchStreamInfo;
  message?: string;
  error?: string;
}

// Security preset configurations
export interface TerminalSecurityPreset {
  name: string;
  description: string;
  sandbox: TerminalSandboxSettings;
}

export const TERMINAL_SECURITY_PRESETS: TerminalSecurityPreset[] = [
  {
    name: 'Sandbox Strict',
    description:
      'Restrict execution to the project workspace and agent session with a limited command allowlist.',
    sandbox: {
      allowedReadDirectories: ['${workspace}', '${session}'],
      allowedWriteDirectories: ['${workspace}', '${session}'],
      allowedCommands: [
        'ls',
        'cat',
        'echo',
        'pwd',
        'cd',
        'mkdir',
        'rmdir',
        'cp',
        'mv',
        'grep',
        'find',
        'head',
        'tail',
        'wc',
      ],
    },
  },
  {
    name: 'Sandbox Moderate',
    description:
      'Allow typical development commands inside the project workspace, agent session, and temporary storage.',
    sandbox: {
      allowedReadDirectories: ['${workspace}', '${session}', '/tmp'],
      allowedWriteDirectories: ['${workspace}', '${session}', '/tmp'],
      allowedCommands: [
        'ls',
        'cat',
        'echo',
        'pwd',
        'npm',
        'yarn',
        'pnpm',
        'bun',
        'git',
        'node',
        'grep',
        'find',
      ],
    },
  },
  {
    name: 'Sandbox Permissive',
    description:
      'Allow all commands but keep filesystem access scoped to the workspace, session, and temp directories.',
    sandbox: {
      allowedReadDirectories: ['${workspace}', '${session}', '/tmp'],
      allowedWriteDirectories: ['${workspace}', '${session}', '/tmp'],
    },
  },
];
