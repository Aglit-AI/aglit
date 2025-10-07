/**
 * Default profile identifiers shared between backend and desktop app
 */

export const DEFAULT_BROWSER_PROFILE_IDS = {
  LOCALHOST: 'browser-profile-localhost',
  AGLIT_DEV_LOCALHOST: 'browser-profile-aglit-dev-localhost',
  NO_SANDBOX: 'browser-profile-no-sandbox',
} as const;

export type DefaultBrowserProfileId =
  (typeof DEFAULT_BROWSER_PROFILE_IDS)[keyof typeof DEFAULT_BROWSER_PROFILE_IDS];

export const DEFAULT_TERMINAL_PROFILE_IDS = {
  SESSION_SANDBOX: 'terminal-profile-session-sandboxed',
  AGLIT_DEV: 'terminal-profile-aglit-dev',
  NO_SANDBOX: 'terminal-profile-no-sandbox',
  SESSION_HOME_READ_ONLY: 'terminal-profile-session-home-readonly',
} as const;

export type DefaultTerminalProfileId =
  (typeof DEFAULT_TERMINAL_PROFILE_IDS)[keyof typeof DEFAULT_TERMINAL_PROFILE_IDS];
