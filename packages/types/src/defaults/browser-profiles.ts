export const DEFAULT_BROWSER_PROFILE_IDS = {
  LOCALHOST: 'browser-profile-localhost',
  AGLIT_DEV_LOCALHOST: 'browser-profile-aglit-dev-localhost',
  NO_SANDBOX: 'browser-profile-no-sandbox',
  BLOCKCHAIN_SANDBOX: 'browser-profile-blockchain-sandbox',
} as const;

export type DefaultBrowserProfileId =
  (typeof DEFAULT_BROWSER_PROFILE_IDS)[keyof typeof DEFAULT_BROWSER_PROFILE_IDS];

export interface BrowserSecuritySettingsDefinition {
  allowedOrigins?: string[];
}

export interface BrowserProfileSessionOptionsDefinition {
  sharedProfileData?: boolean;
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

export const MANAGED_BROWSER_PROFILES: ReadonlyArray<ManagedBrowserProfileDefinition> = [
  {
    id: DEFAULT_BROWSER_PROFILE_IDS.LOCALHOST,
    slug: 'localhost',
    name: 'Localhost Sandbox',
    description: 'Restricted to localhost endpoints only.',
    version: 1,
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
        categories: ['Default'],
      },
    },
  },
  {
    id: DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX,
    slug: 'global',
    name: 'No Sandbox',
    description: 'Full internet access with no restrictions.',
    version: 1,
    settings: {
      securitySettings: {},
      metadata: {
        categories: ['Default'],
      },
      sessionOptions: {
        sharedProfileData: true,
      },
    },
  }
] as const;

export const MANAGED_BROWSER_PROFILE_DEFINITIONS = MANAGED_BROWSER_PROFILES;
