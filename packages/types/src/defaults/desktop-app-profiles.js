'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS =
  exports.DEFAULT_BROWSER_APP_BUNDLE_IDS =
  exports.DEFAULT_DESKTOP_APP_PROFILE_IDS =
    void 0;
exports.DEFAULT_DESKTOP_APP_PROFILE_IDS = {
  ALL_APPS_AND_DESKTOP: 'desktop-app-profile-all-access',
  BROWSER_ONLY: 'desktop-app-profile-browser-only',
};
exports.DEFAULT_BROWSER_APP_BUNDLE_IDS = [
  'com.google.Chrome',
  'com.google.Chrome.beta',
  'com.google.Chrome.canary',
  'com.google.Chrome.dev',
  'org.chromium.Chromium',
  'com.apple.Safari',
  'org.mozilla.firefox',
  'org.mozilla.firefoxdeveloperedition',
  'com.microsoft.edgemac',
  'com.microsoft.edgemac.beta',
  'com.microsoft.edgemac.canary',
  'com.brave.Browser',
  'com.brave.Browser.beta',
  'com.vivaldi.Vivaldi',
];
exports.MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS = [
  {
    id: exports.DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP,
    slug: 'all-apps-desktop',
    name: 'All Apps & Desktop Access',
    description: 'Allows interacting with any macOS application and the raw desktop.',
    version: 2,
    settings: {
      securitySettings: {
        allowedAppIds: ['*', 'desktop'],
      },
      metadata: {
        managed: true,
        categories: ['System'],
      },
    },
  },
  {
    id: exports.DEFAULT_DESKTOP_APP_PROFILE_IDS.BROWSER_ONLY,
    slug: 'browser-only',
    name: 'Browser Only',
    description: 'Restricts desktop automation to browser applications only.',
    version: 2,
    settings: {
      securitySettings: {
        allowedAppIds: [...exports.DEFAULT_BROWSER_APP_BUNDLE_IDS],
      },
      metadata: {
        managed: true,
        categories: ['System'],
      },
    },
  },
];
