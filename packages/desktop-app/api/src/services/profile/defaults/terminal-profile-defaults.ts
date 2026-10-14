import { DEFAULT_TERMINAL_PROFILE_IDS } from '@aglit-ai/types';
import { ContainerRuntime } from '../../core/container-service';
import { LLMProvider } from '../terminal-profile-service';

export interface TerminalSecuritySettingsDefinition {
  shell?: string;
  executionMode?: 'container' | 'unrestricted';
  containerRuntime?: ContainerRuntime;
  allowedCommands?: string[];
  allowedReadDirectories?: string[];
  allowedWriteDirectories?: string[];
  environmentVariables?: Record<string, string>;
  timeoutSeconds?: number;
  maxProcesses?: number;
  primaryProvider?: LLMProvider;
  portMappings?: Array<{ hostPort: number; containerPort: number; protocol?: 'tcp' | 'udp' }>;
  networkAccess?: 'proxy' | 'host' | 'none';
}

export interface TerminalProfileMetadataDefinition {
  managed?: boolean;
  slug?: string;
  categories?: string[];
}

export interface ManagedTerminalProfileDefinition {
  id: (typeof DEFAULT_TERMINAL_PROFILE_IDS)[keyof typeof DEFAULT_TERMINAL_PROFILE_IDS];
  slug: string;
  name: string;
  description: string;
  version: number;
  securitySettings: TerminalSecuritySettingsDefinition;
  metadata?: TerminalProfileMetadataDefinition;
}

export const DEFAULT_TERMINAL_ALLOWED_COMMANDS = [
  'ls',
  'cat',
  'grep',
  'find',
  'rg',
  'ripgrep',
  'ag',
  'ack',
  'mkdir',
  'cp',
  'mv',
  'echo',
  'pwd',
  'head',
  'tail',
  'wc',
  'sort',
  'uniq',
  'touch',
  'file',
  'tree',
  'cut',
  'sed',
  'awk',
  'xargs',
  'less',
  'more',
  'stat',
  'zip',
  'unzip',
  'tar',
  'jq',
  'du',
  'df',
  'claude',
  'codex',
  'aglit',
  'bash',
  'node',
  'npm',
  'env',
];

export const DEFAULT_TERMINAL_ALLOWED_READ_DIRECTORIES = [
  '${session}',
  '${session_tools}',
  '${tmp}',
];

export const DEFAULT_TERMINAL_ALLOWED_WRITE_DIRECTORIES = [
  '${session}',
  '${session_tools}',
  '${tmp}',
];

export const MANAGED_TERMINAL_PROFILE_DEFINITIONS: readonly ManagedTerminalProfileDefinition[] = [
  {
    id: DEFAULT_TERMINAL_PROFILE_IDS.SESSION_SANDBOX,
    slug: 'session-sandbox',
    name: 'Session Sandbox',
    description: 'Restricts execution to the current session directory with limited commands.',
    version: 6, // Updated for system category
    securitySettings: {
      shell: 'bash',
      executionMode: 'container',
      containerRuntime: 'podman',
      allowedCommands: [...DEFAULT_TERMINAL_ALLOWED_COMMANDS],
      allowedReadDirectories: ['${session}', '${session_tools}', '${tmp}'],
      allowedWriteDirectories: ['${session}', '${session_tools}', '${tmp}'],
      timeoutSeconds: 600,
      maxProcesses: 5,
      primaryProvider: 'default',
      portMappings: Array.from({ length: 20 }, (_, i) => ({
        hostPort: 8000 + i,
        containerPort: 8000 + i,
      })),
      networkAccess: 'proxy',
    },
    metadata: {
      managed: true,
      categories: ['System'],
    },
  },
  {
    id: DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX,
    slug: 'no-sandbox',
    name: 'Full Terminal Access',
    description: 'Full terminal access with no restrictions. Use with caution.',
    version: 4, // Explicit native networking for the unrestricted managed profile.
    securitySettings: {
      shell: 'bash',
      executionMode: 'unrestricted',
      networkAccess: 'host',
      allowedCommands: ['*'],
      allowedReadDirectories: ['*', '${session}', '${session_tools}'],
      allowedWriteDirectories: ['*', '${session}', '${session_tools}'],
      primaryProvider: 'default',
    },
    metadata: {
      managed: true,
      categories: ['System'],
    },
  },
] as const;
