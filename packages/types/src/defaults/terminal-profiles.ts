export const DEFAULT_TERMINAL_PROFILE_IDS = {
  SESSION_SANDBOX: 'terminal-profile-session-sandboxed',
  NO_SANDBOX: 'terminal-profile-no-sandbox',
  AGLIT_CONTAINER_SANDBOX: 'terminal-profile-aglit-container-sandbox',
} as const;

export type DefaultTerminalProfileId =
  (typeof DEFAULT_TERMINAL_PROFILE_IDS)[keyof typeof DEFAULT_TERMINAL_PROFILE_IDS];

export interface TerminalProfileMetadataDefinition {
  managed?: boolean;
  slug?: string;
  categories?: string[];
}

export interface TerminalProfileSettingsDefinition {
  metadata?: TerminalProfileMetadataDefinition;
  [key: string]: unknown;
}

export interface ManagedTerminalProfileDefinition {
  id: DefaultTerminalProfileId;
  slug: string;
  name: string;
  description: string;
  version: number;
  settings: TerminalProfileSettingsDefinition;
}

export const MANAGED_TERMINAL_PROFILES: ReadonlyArray<ManagedTerminalProfileDefinition> = [
  {
    id: DEFAULT_TERMINAL_PROFILE_IDS.SESSION_SANDBOX,
    slug: 'session-sandbox',
    name: 'Session Sandbox',
    description: 'A sandboxed terminal environment with limited access to the file system.',
    version: 2,
    settings: {
      metadata: {
        managed: true,
        categories: ['System'],
      },
    },
  },
  {
    id: DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX,
    slug: 'no-sandbox',
    name: 'Full Terminal Access',
    description: 'Full terminal access with no restrictions. Use with caution.',
    version: 2,
    settings: {
      metadata: {
        managed: true,
        categories: ['System'],
      },
    },
  },
  {
    id: DEFAULT_TERMINAL_PROFILE_IDS.AGLIT_CONTAINER_SANDBOX,
    slug: 'aglit-container-sandbox',
    name: 'Aglit Container Sandbox',
    description: 'Containerized terminal profile for Aglit internal agents.',
    version: 1,
    settings: {
      securitySettings: {
        executionMode: 'container',
        containerRuntime: 'docker',
        allowedReadDirectories: ['${session}', '/tmp'],
        allowedWriteDirectories: ['${session}', '/tmp'],
        allowedCommands: ['ls', 'cat', 'echo', 'pwd', 'cd', 'rg', 'node', 'pnpm', 'git'],
        networkAccess: 'proxy',
      },
      metadata: {
        managed: true,
        categories: ['Aglit'],
      },
    },
  },
];

export const MANAGED_TERMINAL_PROFILE_DEFINITIONS = MANAGED_TERMINAL_PROFILES;
