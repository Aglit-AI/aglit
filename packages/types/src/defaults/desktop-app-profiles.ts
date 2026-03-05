export const DEFAULT_DESKTOP_APP_PROFILE_IDS = {
  ALL_APPS_AND_DESKTOP: 'desktop-app-profile-all-access',
  BROWSER_ONLY: 'desktop-app-profile-browser-only',
  AGLIT_BROWSER_ONLY: 'desktop-app-profile-aglit-browser-only',
} as const;

export type DefaultDesktopAppProfileId =
  (typeof DEFAULT_DESKTOP_APP_PROFILE_IDS)[keyof typeof DEFAULT_DESKTOP_APP_PROFILE_IDS];

export interface DesktopAppProfileMetadataDefinition {
  managed?: boolean;
  slug?: string;
  categories?: string[];
}

export interface DesktopAppSecuritySettingsDefinition {
  allowedAppIds: string[];
}

export interface DesktopAppProfileSettingsDefinition {
  securitySettings: DesktopAppSecuritySettingsDefinition;
  metadata?: DesktopAppProfileMetadataDefinition;
  [key: string]: unknown;
}

export interface ManagedDesktopAppProfileDefinition {
  id: DefaultDesktopAppProfileId;
  slug: string;
  name: string;
  description: string;
  version: number;
  settings: DesktopAppProfileSettingsDefinition;
}

export const DEFAULT_BROWSER_APP_BUNDLE_IDS = [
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
] as const;

export const MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS: ReadonlyArray<ManagedDesktopAppProfileDefinition> =
  [
    {
      id: DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP,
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
      id: DEFAULT_DESKTOP_APP_PROFILE_IDS.BROWSER_ONLY,
      slug: 'browser-only',
      name: 'Browser Only',
      description: 'Restricts desktop automation to browser applications only.',
      version: 2,
      settings: {
        securitySettings: {
          allowedAppIds: [...DEFAULT_BROWSER_APP_BUNDLE_IDS],
        },
        metadata: {
          managed: true,
          categories: ['System'],
        },
      },
    },
    {
      id: DEFAULT_DESKTOP_APP_PROFILE_IDS.AGLIT_BROWSER_ONLY,
      slug: 'aglit-browser-only',
      name: 'Aglit Browser-Only Desktop Access',
      description:
        'Restrict desktop automation to browser applications for internal web workflows.',
      version: 1,
      settings: {
        securitySettings: {
          allowedAppIds: [...DEFAULT_BROWSER_APP_BUNDLE_IDS],
        },
        metadata: {
          managed: true,
          categories: ['Aglit'],
        },
      },
    },
  ];
