import generatedBrowserProfiles from './generated/browser-profiles.generated.json';

export const DEFAULT_BROWSER_PROFILE_IDS = {
  LOCALHOST: 'browser-profile-localhost',
  AGLIT_DEV_LOCALHOST: 'browser-profile-aglit-dev-localhost',
  NO_SANDBOX: 'browser-profile-no-sandbox',
  BLOCKCHAIN_SANDBOX: 'browser-profile-blockchain-sandbox',
  GOOGLE: 'browser-profile-google',
  LINKEDIN_GMAIL: 'browser-profile-linkedin-gmail',
} as const;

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

export const GENERATED_BROWSER_PROFILES: ManagedBrowserProfileDefinition[] = Array.isArray(
  generatedBrowserProfiles
)
  ? (generatedBrowserProfiles as ManagedBrowserProfileDefinition[])
  : [];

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
    id: DEFAULT_BROWSER_PROFILE_IDS.BLOCKCHAIN_SANDBOX,
    slug: 'blockchain-sandbox',
    name: 'Blockchain Explorer Sandbox',
    description:
      'Restricted to major blockchain explorers for cryptocurrency research and analysis.',
    version: 1,
    settings: {
      securitySettings: {
        allowedOrigins: [
          'https://*.blockchain.com/*',
          'https://*.etherscan.io/*',
          'https://*.blockchair.com/*',
          'https://*.btc.com/*',
          'https://*.blockcypher.com/*',
          'https://*.blockstream.info/*',
          'https://blockchain.com/*',
          'https://etherscan.io/*',
          'https://blockchair.com/*',
          'https://btc.com/*',
          'https://blockcypher.com/*',
          'https://blockstream.info/*',
        ],
      },
      metadata: {
        managed: true,
        categories: ['Default', 'Finance', 'Cryptocurrency'],
      },
      networkAccessControls: {
        allowAllByDefault: false,
        allowedDomains: [
          'blockchain.com',
          'etherscan.io',
          'blockchair.com',
          'btc.com',
          'blockcypher.com',
          'blockstream.info',
        ],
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
      sessionOptions: {},
    },
  },
  {
    id: DEFAULT_BROWSER_PROFILE_IDS.GOOGLE,
    slug: 'google',
    name: 'Google Services',
    description:
      'Access to Google services including Gmail, Calendar, Drive, and other Google applications.',
    version: 1,
    settings: {
      securitySettings: {
        allowedOrigins: [
          'https://*.google.com/*',
          'https://*.googleapis.com/*',
          'https://accounts.google.com/*',
        ],
      },
      metadata: {
        categories: ['Default', 'Productivity'],
        managed: true,
      },
      networkAccessControls: {
        allowAllByDefault: false,
        allowedDomains: [
          'google.com',
          'gmail.com',
          'calendar.google.com',
          'drive.google.com',
          'docs.google.com',
          'sheets.google.com',
          'slides.google.com',
        ],
      },
    },
  },
  {
    id: DEFAULT_BROWSER_PROFILE_IDS.LINKEDIN_GMAIL,
    slug: 'linkedin-gmail',
    name: 'LinkedIn and Gmail',
    description: 'Access to LinkedIn and Gmail for outreach and communication tasks.',
    version: 1,
    settings: {
      securitySettings: {
        allowedOrigins: [
          'https://*.linkedin.com/*',
          'https://*.google.com/*',
          'https://*.gmail.com/*',
        ],
      },
      metadata: {
        categories: ['Default', 'Communication'],
        managed: true,
      },
      networkAccessControls: {
        allowAllByDefault: false,
        allowedDomains: [
          'linkedin.com',
          'linkedin.cn',
          'www.linkedin.com',
          'gmail.com',
          'mail.google.com',
          'inbox.google.com',
        ],
      },
    },
  },
] as const;

export const MANAGED_BROWSER_PROFILE_DEFINITIONS = MANAGED_BROWSER_PROFILES;
