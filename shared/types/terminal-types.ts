/**
 * Terminal Types
 * TypeScript interfaces for terminal profiles and access controls
 */

// Terminal access controls interface
export interface TerminalAccessControls {
  allowedDirectories?: string[];
  blockedDirectories?: string[];
  allowedCommands?: string[];
  blockedCommands?: string[];
  allowAllCommands: boolean;
  restrictRootAccess?: boolean;
  maxExecutionTime?: number; // in milliseconds
  allowEnvironmentVariables?: string[];
  blockedEnvironmentVariables?: string[];
  useRestrictedShell?: boolean; // rbash integration
  allowedShellFeatures?: TerminalShellFeature[];
  workingDirectoryRestriction?: 'none' | 'profile-only' | 'subdirectories-only';
}

// Terminal shell features that can be controlled
export type TerminalShellFeature =
  | 'file_redirection'
  | 'pipe_operations'
  | 'background_processes'
  | 'shell_expansion'
  | 'command_substitution'
  | 'history_access'
  | 'job_control'
  | 'alias_creation'
  | 'function_definition';

// Terminal Profile interface
export interface TerminalProfile {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  lastUsed?: string;
  isActive?: boolean;
  defaultWorkingDirectory?: string;
  settings?: {
    accessControls?: TerminalAccessControls;
    shellPreferences?: {
      preferredShell?: string; // 'bash', 'zsh', 'rbash', 'sh'
      promptCustomization?: string;
      initCommands?: string[]; // Commands to run on session start
    };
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
  defaultWorkingDirectory?: string;
  settings?: TerminalProfile['settings'];
}

// Terminal profile update request
export interface UpdateTerminalProfileRequest {
  name?: string;
  description?: string;
  defaultWorkingDirectory?: string;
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
  accessControls: TerminalAccessControls;
}

export const TERMINAL_SECURITY_PRESETS: TerminalSecurityPreset[] = [
  {
    name: 'Strict',
    description: 'Maximum security with restricted access to system directories and limited commands',
    accessControls: {
      allowAllCommands: false,
      allowedCommands: ['ls', 'cat', 'echo', 'pwd', 'cd', 'mkdir', 'rmdir', 'cp', 'mv', 'grep', 'find', 'head', 'tail', 'wc'],
      blockedDirectories: ['/etc', '/sys', '/proc', '/dev', '/var', '/usr', '/bin', '/sbin', '/root'],
      restrictRootAccess: true,
      maxExecutionTime: 30000, // 30 seconds
      useRestrictedShell: true,
      allowedShellFeatures: ['file_redirection'],
      workingDirectoryRestriction: 'profile-only',
      blockedEnvironmentVariables: ['PATH', 'LD_LIBRARY_PATH', 'LD_PRELOAD']
    }
  },
  {
    name: 'Moderate',
    description: 'Balanced security with reasonable restrictions for development work',
    accessControls: {
      allowAllCommands: false,
      blockedCommands: ['rm -rf', 'sudo', 'su', 'chmod 777', 'chown', 'mount', 'umount', 'fdisk', 'mkfs'],
      allowedDirectories: ['~', '~/Documents', '~/Desktop', '~/Downloads', '/tmp'],
      restrictRootAccess: true,
      maxExecutionTime: 120000, // 2 minutes
      useRestrictedShell: false,
      allowedShellFeatures: ['file_redirection', 'pipe_operations', 'shell_expansion'],
      workingDirectoryRestriction: 'subdirectories-only'
    }
  },
  {
    name: 'Permissive',
    description: 'Minimal restrictions for advanced users and system administration',
    accessControls: {
      allowAllCommands: true,
      blockedCommands: ['rm -rf /', 'mkfs', 'dd if=/dev/zero'],
      restrictRootAccess: false,
      maxExecutionTime: 300000, // 5 minutes
      useRestrictedShell: false,
      allowedShellFeatures: [
        'file_redirection',
        'pipe_operations',
        'background_processes',
        'shell_expansion',
        'command_substitution',
        'history_access',
        'job_control',
        'alias_creation',
        'function_definition'
      ],
      workingDirectoryRestriction: 'none'
    }
  }
];