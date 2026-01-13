export declare const DEFAULT_TERMINAL_PROFILE_IDS: {
  readonly SESSION_SANDBOX: 'terminal-profile-session-sandboxed';
  readonly NO_SANDBOX: 'terminal-profile-no-sandbox';
};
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
export declare const MANAGED_TERMINAL_PROFILES: ReadonlyArray<ManagedTerminalProfileDefinition>;
export declare const MANAGED_TERMINAL_PROFILE_DEFINITIONS: readonly ManagedTerminalProfileDefinition[];
