/**
 * Terminal Types
 * TypeScript interfaces for terminal profiles and access controls
 */

// Terminal security configuration interface shared across apps
export interface TerminalSecuritySettings {
  workingDirectory?: string;
  allowedReadDirectories?: string[];
  allowedWriteDirectories?: string[];
  allowedCommands?: string[];
  environmentVariables?: Record<string, string>;
  shell?: string;
  timeoutSeconds?: number;
  maxProcesses?: number;
  primaryProvider?: 'claude' | 'codex' | 'default';
}

// Legacy alias retained for backwards compatibility
export type TerminalSandboxSettings = Pick<
  TerminalSecuritySettings,
  'allowedReadDirectories' | 'allowedWriteDirectories' | 'allowedCommands'
>;

export interface TerminalProfileMetadata {
  managed?: boolean;
  slug?: string;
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
      preferredShell?: string; // 'bash', 'zsh', 'rbash', 'sh'
      promptCustomization?: string;
      initCommands?: string[]; // Commands to run on session start
    };
    metadata?: TerminalProfileMetadata;
    [key: string]: any;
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

// Security preset configurations
export interface TerminalSecurityPreset {
  name: string;
  description: string;
  sandbox: TerminalSandboxSettings;
}

export const TERMINAL_SECURITY_PRESETS: TerminalSecurityPreset[] = [
  {
    name: 'Strict',
    description: 'Maximum security with restricted access to system directories and limited commands',
    sandbox: {
      allowedReadDirectories: ['${workspace}', '${session}'],
      allowedWriteDirectories: ['${workspace}', '${session}'],
      allowedCommands: ['ls', 'cat', 'echo', 'pwd', 'cd', 'mkdir', 'rmdir', 'cp', 'mv', 'grep', 'find', 'head', 'tail', 'wc']
    }
  },
  {
    name: 'Moderate',
    description: 'Balanced security with reasonable restrictions for development work',
    sandbox: {
      allowedReadDirectories: ['${workspace}', '${session}', '/tmp'],
      allowedWriteDirectories: ['${workspace}', '${session}', '/tmp'],
      allowedCommands: ['ls', 'cat', 'echo', 'pwd', 'npm', 'yarn', 'pnpm', 'git', 'node', 'bun', 'grep', 'find']
    }
  },
  {
    name: 'Permissive',
    description: 'Minimal restrictions for advanced users and system administration',
    sandbox: {
      allowedReadDirectories: ['${workspace}', '${session}', '/tmp'],
      allowedWriteDirectories: ['${workspace}', '${session}', '/tmp'],
      allowedCommands: undefined
    }
  }
];
