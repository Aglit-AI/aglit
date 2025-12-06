export const DEFAULT_DESKTOP_APP_PROFILE_IDS = {
  ALL_APPS_AND_DESKTOP: 'desktop-app-profile-all-access',
  BROWSER_ONLY: 'desktop-app-profile-browser-only',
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

export const MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS: ReadonlyArray<ManagedDesktopAppProfileDefinition> =
  [
    {
      id: DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP,
      slug: 'all-apps-desktop',
      name: 'All Apps & Desktop Access',
      description: 'Allows interacting with any macOS application and the raw desktop.',
      version: 1,
      settings: {
        securitySettings: {
          allowedAppIds: ['*', 'desktop'],
        },
        metadata: {
          managed: true,
          categories: ['Default'],
        },
      },
    },
    {
      id: DEFAULT_DESKTOP_APP_PROFILE_IDS.BROWSER_ONLY,
      slug: 'browser-only',
      name: 'Browser Only',
      description: 'Restricts desktop automation to browser applications only.',
      version: 1,
      settings: {
        securitySettings: {
          allowedAppIds: ['browser'],
        },
        metadata: {
          managed: true,
          categories: ['Default'],
        },
      },
    },
  ];

