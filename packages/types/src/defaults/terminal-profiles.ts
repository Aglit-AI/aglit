export const DEFAULT_TERMINAL_PROFILE_IDS = {
  SESSION_SANDBOX: 'terminal-profile-session-sandboxed',
  NO_SANDBOX: 'terminal-profile-no-sandbox',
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
];

export const MANAGED_TERMINAL_PROFILE_DEFINITIONS = MANAGED_TERMINAL_PROFILES;
