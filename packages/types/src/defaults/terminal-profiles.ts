export const DEFAULT_TERMINAL_PROFILE_IDS = {
  SESSION_SANDBOX: 'terminal-profile-session-sandboxed',
  NO_SANDBOX: 'terminal-profile-no-sandbox',
  SESSION_HOME_READ_ONLY: 'terminal-profile-session-home-readonly',
  SESSION_HOME_READ_WRITE: 'terminal-profile-session-home-read-write',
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
    version: 1,
    settings: {
      metadata: {
        categories: ['Default'],
      },
    },
  },
  {
    id: DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX,
    slug: 'no-sandbox',
    name: 'No Sandbox',
    description: 'A terminal environment with full access to the file system.',
    version: 1,
    settings: {
      metadata: {
        categories: ['Default'],
      },
    },
  },
  {
    id: DEFAULT_TERMINAL_PROFILE_IDS.SESSION_HOME_READ_ONLY,
    slug: 'session-home-read-only',
    name: 'Session Home (Read-Only)',
    description: 'A terminal environment with read-only access to the session home directory.',
    version: 1,
    settings: {
      metadata: {
        categories: ['Default'],
      },
    },
  },
  {
    id: DEFAULT_TERMINAL_PROFILE_IDS.SESSION_HOME_READ_WRITE,
    slug: 'session-home-read-write',
    name: 'Session Home (Read/Write)',
    description: 'A terminal environment with read/write access to the session home directory.',
    version: 1,
    settings: {
      metadata: {
        categories: ['Default'],
      },
    },
  },
];

export const MANAGED_TERMINAL_PROFILE_DEFINITIONS = MANAGED_TERMINAL_PROFILES;
