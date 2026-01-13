export declare const DEFAULT_DESKTOP_APP_PROFILE_IDS: {
  readonly ALL_APPS_AND_DESKTOP: 'desktop-app-profile-all-access';
  readonly BROWSER_ONLY: 'desktop-app-profile-browser-only';
};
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
export declare const DEFAULT_BROWSER_APP_BUNDLE_IDS: readonly [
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
export declare const MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS: ReadonlyArray<ManagedDesktopAppProfileDefinition>;
