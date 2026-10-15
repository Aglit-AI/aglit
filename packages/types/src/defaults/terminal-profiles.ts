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

/** Native terminals run inside the managed VM. Historical profile IDs above remain
 * readable, but new installations must not advertise retired sandbox backends. */
export const MANAGED_TERMINAL_PROFILES: ReadonlyArray<ManagedTerminalProfileDefinition> = [];

export const MANAGED_TERMINAL_PROFILE_DEFINITIONS = MANAGED_TERMINAL_PROFILES;
