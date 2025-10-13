import { DEFAULT_TERMINAL_PROFILE_IDS } from '@aglit-ai/types';
import { ContainerRuntime } from '../../core/container-service';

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
  primaryProvider?: 'claude' | 'codex' | 'default';
}

export interface ManagedTerminalProfileDefinition {
  id: (typeof DEFAULT_TERMINAL_PROFILE_IDS)[keyof typeof DEFAULT_TERMINAL_PROFILE_IDS];
  slug: string;
  name: string;
  description: string;
  version: number;
  securitySettings: TerminalSecuritySettingsDefinition;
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
  '${workspace}',
  '${session}',
  '${session_tools}',
  '/tmp',
];

export const DEFAULT_TERMINAL_ALLOWED_WRITE_DIRECTORIES = [
  '${workspace}',
  '${session}',
  '${session_tools}',
  '/tmp',
];

export const MANAGED_TERMINAL_PROFILE_DEFINITIONS: readonly ManagedTerminalProfileDefinition[] = [
  {
    id: DEFAULT_TERMINAL_PROFILE_IDS.SESSION_SANDBOX,
    slug: 'session-sandbox',
    name: 'Session Sandbox',
    description: 'Restricts execution to the current session directory with limited commands.',
    version: 2, // Updated for isolated workspace support
    securitySettings: {
      shell: 'bash',
      executionMode: 'container',
      containerRuntime: 'podman',
      allowedCommands: [...DEFAULT_TERMINAL_ALLOWED_COMMANDS],
      allowedReadDirectories: ['${session}', '${session_tools}', '/tmp'],
      allowedWriteDirectories: ['${session}', '${session_tools}', '/tmp'],
      timeoutSeconds: 600,
      maxProcesses: 5,
      primaryProvider: 'default',
    },
  },
  {
    id: DEFAULT_TERMINAL_PROFILE_IDS.AGLIT_DEV,
    slug: 'aglit-dev',
    name: 'Aglit Repository Sandbox',
    description:
      'Unrestricted tooling within the Aglit AI repository for debugging the desktop app.',
    version: 1,
    securitySettings: {
      shell: 'bash',
      executionMode: 'container',
      containerRuntime: 'podman',
      allowedCommands: [
        ...DEFAULT_TERMINAL_ALLOWED_COMMANDS,
        'npm',
        'npx',
        'node',
        'yarn',
        'pnpm',
        'git',
        'kill',
        'lsof',
        'ps',
        'open',
      ],
      allowedReadDirectories: ['${session}', '${session_tools}', '${workspace}'],
      allowedWriteDirectories: ['${session}', '${session_tools}', '${workspace}'],
      timeoutSeconds: 900,
      maxProcesses: 10,
      primaryProvider: 'default',
    },
  },
  {
    id: DEFAULT_TERMINAL_PROFILE_IDS.SESSION_HOME_READ_ONLY,
    slug: 'session-home-readonly',
    name: 'Session Home Read-Only',
    description:
      'Read-only access to the home directory with writes confined to the session workspace.',
    version: 1,
    securitySettings: {
      shell: 'bash',
      executionMode: 'container',
      containerRuntime: 'podman',
      allowedCommands: [...DEFAULT_TERMINAL_ALLOWED_COMMANDS],
      allowedReadDirectories: ['${session}', '${session_tools}', '${home}', '/tmp'],
      allowedWriteDirectories: ['${session}', '${session_tools}', '/tmp'],
      timeoutSeconds: 600,
      maxProcesses: 5,
      primaryProvider: 'default',
    },
  },
  {
    id: DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX,
    slug: 'no-sandbox',
    name: 'No Sandbox',
    description: 'Provides unrestricted access to the local environment. Use with caution.',
    version: 1,
    securitySettings: {
      shell: 'bash',
      executionMode: 'unrestricted',
      allowedCommands: ['*'],
      allowedReadDirectories: ['*', '${session}', '${session_tools}'],
      allowedWriteDirectories: ['*', '${session}', '${session_tools}'],
      primaryProvider: 'default',
    },
  },
] as const;
