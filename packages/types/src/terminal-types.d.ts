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
export type { TerminalProfile, TerminalSession, TerminalSecuritySettings, TerminalPortMapping };
export type TerminalSandboxSettings = Partial<
  Pick<
    TerminalSecuritySettings,
    'allowedReadDirectories' | 'allowedWriteDirectories' | 'allowedCommands' | 'containerRuntime'
  >
>;
export interface TerminalCommandRequest {
  command: string;
  workingDirectory?: string;
  profileId?: string;
  sessionId?: string;
  timeout?: number;
  environmentVariables?: Record<string, string>;
}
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
export interface TerminalSecurityValidation {
  isAllowed: boolean;
  reason?: string;
  blockedBy?: 'directory' | 'command' | 'environment' | 'shell_feature' | 'root_access';
  suggestion?: string;
}
export interface CreateTerminalProfileRequest {
  name: string;
  description?: string;
  settings?: TerminalProfile['settings'];
}
export interface UpdateTerminalProfileRequest {
  name?: string;
  description?: string;
  settings?: TerminalProfile['settings'];
}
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
export interface TerminalSecurityPreset {
  name: string;
  description: string;
  sandbox: TerminalSandboxSettings;
}
export declare const TERMINAL_SECURITY_PRESETS: TerminalSecurityPreset[];
