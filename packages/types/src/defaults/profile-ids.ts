export {
  DEFAULT_BROWSER_PROFILE_IDS,
  MANAGED_BROWSER_PROFILE_DEFINITIONS,
  MANAGED_BROWSER_PROFILES,
  type DefaultBrowserProfileId,
  type BrowserSecuritySettingsDefinition,
  type BrowserProfileMetadataDefinition,
  type BrowserProfileSettingsDefinition,
  type ManagedBrowserProfileDefinition,
} from './browser-profiles';

export const DEFAULT_TERMINAL_PROFILE_IDS = {
  SESSION_SANDBOX: 'terminal-profile-session-sandboxed',
  NO_SANDBOX: 'terminal-profile-no-sandbox',
  SESSION_HOME_READ_ONLY: 'terminal-profile-session-home-readonly',
} as const;

export type DefaultTerminalProfileId =
  (typeof DEFAULT_TERMINAL_PROFILE_IDS)[keyof typeof DEFAULT_TERMINAL_PROFILE_IDS];
