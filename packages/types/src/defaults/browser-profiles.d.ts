export declare const DEFAULT_BROWSER_PROFILE_IDS: {
  readonly LOCALHOST: 'browser-profile-localhost';
  readonly NO_SANDBOX: 'browser-profile-no-sandbox';
};
export type DefaultBrowserProfileId =
  (typeof DEFAULT_BROWSER_PROFILE_IDS)[keyof typeof DEFAULT_BROWSER_PROFILE_IDS];
export interface BrowserSecuritySettingsDefinition {
  allowedOrigins?: string[];
}
export interface BrowserProfileSessionOptionsDefinition {
  [key: string]: unknown;
}
export interface BrowserProfileMetadataDefinition {
  managed?: boolean;
  slug?: string;
  categories?: string[];
}
export interface BrowserProfileSettingsDefinition {
  securitySettings?: BrowserSecuritySettingsDefinition;
  metadata?: BrowserProfileMetadataDefinition;
  sessionOptions?: BrowserProfileSessionOptionsDefinition;
  networkAccessControls?: {
    allowAllByDefault?: boolean;
    allowedDomains?: string[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}
export interface ManagedBrowserProfileDefinition {
  id: DefaultBrowserProfileId;
  slug: string;
  name: string;
  description: string;
  version: number;
  settings: BrowserProfileSettingsDefinition;
}
export declare const GENERATED_BROWSER_PROFILES: ManagedBrowserProfileDefinition[];
export declare const MANAGED_BROWSER_PROFILES: ReadonlyArray<ManagedBrowserProfileDefinition>;
export declare const MANAGED_BROWSER_PROFILE_DEFINITIONS: readonly ManagedBrowserProfileDefinition[];
