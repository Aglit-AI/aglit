/**
 * Terminal Types
 * TypeScript interfaces for terminal profiles and access controls
 *
 * NOTE: Core types (TerminalProfile, TerminalSession, TerminalSecuritySettings,
 * TerminalPortMapping) are auto-generated from packages/types/schema/tool-schemas/system.yaml
 * and exported from generated/tool-schemas.ts
 */
import type {
  TerminalProfile,
  TerminalSession,
  TerminalSecuritySettings,
  TerminalPortMapping,
} from './generated/tool-schemas';

// Re-export generated types for backwards compatibility
export type { TerminalProfile, TerminalSession, TerminalSecuritySettings, TerminalPortMapping };

// Legacy alias retained for backwards compatibility (all properties optional)
export type TerminalSandboxSettings = Partial<Pick<
  TerminalSecuritySettings,
  'allowedReadDirectories' | 'allowedWriteDirectories' | 'allowedCommands' | 'containerRuntime'
>>;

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
    description: 'Restrict execution to the agent session with a limited command allowlist.',
    sandbox: {
      allowedReadDirectories: ['${session}'],
      allowedWriteDirectories: ['${session}'],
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
    description: 'Allow typical development commands inside the agent session plus /tmp.',
    sandbox: {
      allowedReadDirectories: ['${session}', '/tmp'],
      allowedWriteDirectories: ['${session}', '/tmp'],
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
    description: 'Allow all commands but keep filesystem access scoped to the session and tmp directories.',
    sandbox: {
      allowedReadDirectories: ['${session}', '/tmp'],
      allowedWriteDirectories: ['${session}', '/tmp'],
    },
  },
];
