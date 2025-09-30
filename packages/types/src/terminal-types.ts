/**
 * Terminal Types
 * TypeScript interfaces for terminal profiles and access controls
 */

// Terminal access controls interface
export interface TerminalAccessControls {
  allowedDirectories?: string[]; // Use ["*"] for all directories
  allowedCommands?: string[]; // Use ["*"] for all commands
  allowAllCommands: boolean;
  restrictRootAccess?: boolean;
  maxExecutionTime?: number; // in milliseconds
  allowEnvironmentVariables?: string[];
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
      preferredShell?: string; // 'bash', 'zsh', 'sh'
      promptCustomization?: string;
      initCommands?: string[]; // Commands to run on session start
    };
    llmProvider?: {
      provider: 'claude' | 'codex' | 'default'; // LLM provider for file analysis and coding
      model?: string; // Model name (e.g., 'claude-3-sonnet', 'gpt-4')
      temperature?: number; // Temperature for analysis tasks
      maxTokens?: number; // Max tokens for responses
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
    name: 'Docker Strict',
    description: 'Maximum security with Docker container isolation and limited commands',
    accessControls: {
      allowAllCommands: false,
      allowedCommands: ['ls', 'cat', 'echo', 'pwd', 'cd', 'mkdir', 'rmdir', 'cp', 'mv', 'grep', 'find', 'head', 'tail', 'wc'],
      allowedDirectories: ['~'],
      restrictRootAccess: true,
      maxExecutionTime: 30000, // 30 seconds
      allowedShellFeatures: ['file_redirection'],
      workingDirectoryRestriction: 'profile-only'
    }
  },
  {
    name: 'Docker Moderate',
    description: 'Balanced security with Docker container and reasonable directory access for development',
    accessControls: {
      allowAllCommands: false,
      allowedCommands: ['*'], // Allow all commands, rely on Docker for security
      allowedDirectories: ['~', '~/Documents', '~/Desktop', '~/Downloads', '/tmp'],
      restrictRootAccess: true,
      maxExecutionTime: 120000, // 2 minutes
      allowedShellFeatures: ['file_redirection', 'pipe_operations', 'shell_expansion'],
      workingDirectoryRestriction: 'subdirectories-only'
    }
  },
  {
    name: 'Unrestricted',
    description: 'No containerization - direct system access (use with caution)',
    accessControls: {
      allowAllCommands: true,
      allowedCommands: ['*'], // Allow all commands
      allowedDirectories: ['*'], // Allow all directories
      restrictRootAccess: false,
      maxExecutionTime: 300000, // 5 minutes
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