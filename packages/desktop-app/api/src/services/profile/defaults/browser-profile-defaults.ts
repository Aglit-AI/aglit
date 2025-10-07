import { DEFAULT_BROWSER_PROFILE_IDS } from '@aglit-ai/types';

export interface BrowserSecuritySettingsDefinition {
  allowedOrigins?: string[];
}

export interface ManagedBrowserProfileDefinition {
  id: (typeof DEFAULT_BROWSER_PROFILE_IDS)[keyof typeof DEFAULT_BROWSER_PROFILE_IDS];
  slug: string;
  name: string;
  description: string;
  version: number;
  settings: {
    securitySettings?: BrowserSecuritySettingsDefinition;
    metadata?: {
      managed?: boolean;
      slug?: string;
    };
  };
}

export const MANAGED_BROWSER_PROFILE_DEFINITIONS: readonly ManagedBrowserProfileDefinition[] = [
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
          'https://*.local:*'
        ]
      }
    }
  },
  {
    id: DEFAULT_BROWSER_PROFILE_IDS.AGLIT_DEV_LOCALHOST,
    slug: 'aglit-dev-localhost',
    name: 'Aglit Dev Localhost',
    description: 'Electron debugging profile limited to localhost resources for the Aglit app.',
    version: 1,
    settings: {
      securitySettings: {
        allowedOrigins: [
          'http://localhost:*',
          'https://localhost:*',
          'http://127.0.0.1:*',
          'https://127.0.0.1:*'
        ]
      },
      metadata: {
        managed: true,
        slug: 'aglit-dev-localhost'
      }
    }
  },
  {
    id: DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX,
    slug: 'global',
    name: 'No Sandbox',
    description: 'Full internet access with no restrictions.',
    version: 1,
    settings: {
      securitySettings: {}
    }
  }
] as const;
