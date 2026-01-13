'use strict';
const __importDefault =
  (this && this.__importDefault) ||
  function (mod) {
    return mod && mod.__esModule ? mod : { default: mod };
  };
Object.defineProperty(exports, '__esModule', { value: true });
exports.MANAGED_BROWSER_PROFILE_DEFINITIONS =
  exports.MANAGED_BROWSER_PROFILES =
  exports.GENERATED_BROWSER_PROFILES =
  exports.DEFAULT_BROWSER_PROFILE_IDS =
    void 0;
const browser_profiles_generated_json_1 = __importDefault(
  require('./generated/browser-profiles.generated.json')
);
exports.DEFAULT_BROWSER_PROFILE_IDS = {
  LOCALHOST: 'browser-profile-localhost',
  NO_SANDBOX: 'browser-profile-no-sandbox',
};
exports.GENERATED_BROWSER_PROFILES = Array.isArray(browser_profiles_generated_json_1.default)
  ? browser_profiles_generated_json_1.default
  : [];
exports.MANAGED_BROWSER_PROFILES = [
  {
    id: exports.DEFAULT_BROWSER_PROFILE_IDS.LOCALHOST,
    slug: 'localhost',
    name: 'Localhost Sandbox',
    description: 'Restricted to localhost endpoints only.',
    version: 2,
    settings: {
      securitySettings: {
        allowedOrigins: [
          'http://localhost:*',
          'https://localhost:*',
          'http://127.0.0.1:*',
          'https://127.0.0.1:*',
          'http://*.local:*',
          'https://*.local:*',
        ],
      },
      metadata: {
        managed: true,
        categories: ['System'],
      },
    },
  },
  {
    id: exports.DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX,
    slug: 'global',
    name: 'Full Internet Access',
    description: 'Full internet access with no restrictions.',
    version: 2,
    settings: {
      securitySettings: {},
      metadata: {
        managed: true,
        categories: ['System'],
      },
      sessionOptions: {},
    },
  },
];
exports.MANAGED_BROWSER_PROFILE_DEFINITIONS = exports.MANAGED_BROWSER_PROFILES;
