'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.MANAGED_TERMINAL_PROFILE_DEFINITIONS =
  exports.MANAGED_TERMINAL_PROFILES =
  exports.DEFAULT_TERMINAL_PROFILE_IDS =
    void 0;
exports.DEFAULT_TERMINAL_PROFILE_IDS = {
  SESSION_SANDBOX: 'terminal-profile-session-sandboxed',
  NO_SANDBOX: 'terminal-profile-no-sandbox',
};
exports.MANAGED_TERMINAL_PROFILES = [
  {
    id: exports.DEFAULT_TERMINAL_PROFILE_IDS.SESSION_SANDBOX,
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
    id: exports.DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX,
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
exports.MANAGED_TERMINAL_PROFILE_DEFINITIONS = exports.MANAGED_TERMINAL_PROFILES;
