import generatedBrowserProfiles from './generated/browser-profiles.generated.json';
import { SHARED_PERSONALIZATION_NEWS_PROVIDERS } from '../personalization-inspirations';

export const DEFAULT_BROWSER_PROFILE_IDS = {
  LOCALHOST: 'browser-profile-localhost',
  NO_SANDBOX: 'browser-profile-no-sandbox',
  LUCAS_REAL: 'browser-profile-lucas-real',
  AGLIT_CLOUDFLARE_RESTRICTED: 'browser-profile-aglit-cloudflare-restricted',
  AGLIT_REDDIT_RESTRICTED: 'browser-profile-aglit-reddit-restricted',
  MYRA_PERSONALIZATION_RESTRICTED: 'browser-profile-myra-personalization-restricted',
} as const;

export type DefaultBrowserProfileId =
  (typeof DEFAULT_BROWSER_PROFILE_IDS)[keyof typeof DEFAULT_BROWSER_PROFILE_IDS];

export interface BrowserSecuritySettingsDefinition {
  allowedOrigins?: string[];
}

export const BROWSER_PROFILE_SESSION_MODES = [
  'real',
  'ephemeral-sandbox',
  'reusable-sandbox',
] as const;

export type BrowserProfileSessionModeDefinition = (typeof BROWSER_PROFILE_SESSION_MODES)[number];

export interface BrowserProfileCookieDefinition {
  name: string;
  value: string;
  url?: string;
  domain?: string;
  path?: string;
  expires?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
}

export interface BrowserProfileSessionOptionsDefinition {
  mode?: BrowserProfileSessionModeDefinition;
  initialCookies?: BrowserProfileCookieDefinition[];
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

const buildAllowedOriginsForDomain = (domain: string): string[] => {
  const normalizedDomain = domain.trim().toLowerCase();
  if (!normalizedDomain) {
    return [];
  }
  return [`https://${normalizedDomain}/*`, `https://*.${normalizedDomain}/*`];
};

const MYRA_NEWS_ALLOWED_ORIGINS = Array.from(
  new Set(
    SHARED_PERSONALIZATION_NEWS_PROVIDERS.flatMap(provider =>
      buildAllowedOriginsForDomain(provider.domain)
    )
  )
);

export const MANAGED_BROWSER_PROFILES: ReadonlyArray<ManagedBrowserProfileDefinition> = [
  {
    id: DEFAULT_BROWSER_PROFILE_IDS.LOCALHOST,
    slug: 'localhost',
    name: 'Localhost Sandbox',
    description: 'Restricted to localhost endpoints only.',
    version: 3,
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
    id: DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX,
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
    },
  },
  {
    id: DEFAULT_BROWSER_PROFILE_IDS.LUCAS_REAL,
    slug: 'lucas-real',
    name: 'Lucas Real Browser',
    description: 'Full internet access, but always use the real user browser.',
    version: 1,
    settings: {
      securitySettings: {},
      metadata: {
        managed: true,
        categories: ['System'],
      },
      sessionOptions: {
        mode: 'real',
      },
    },
  },
  {
    id: DEFAULT_BROWSER_PROFILE_IDS.AGLIT_CLOUDFLARE_RESTRICTED,
    slug: 'aglit-cloudflare-restricted',
    name: 'Aglit Cloudflare + Linear Only',
    description:
      'Restrict browser access for Cloudflare security workflows to Cloudflare and Linear only.',
    version: 1,
    settings: {
      securitySettings: {
        allowedOrigins: [
          'https://dash.cloudflare.com/*',
          'https://www.cloudflare.com/*',
          'https://linear.app/*',
        ],
      },
      metadata: {
        managed: true,
        categories: ['Aglit', 'Security', 'Operations'],
      },
    },
  },
  {
    id: DEFAULT_BROWSER_PROFILE_IDS.AGLIT_REDDIT_RESTRICTED,
    slug: 'aglit-reddit-only',
    name: 'Aglit Reddit Only',
    description: 'Restrict browser access for moderation workflows to Reddit only.',
    version: 1,
    settings: {
      securitySettings: {
        allowedOrigins: [
          'https://reddit.com/*',
          'https://www.reddit.com/*',
          'https://*.reddit.com/*',
        ],
      },
      metadata: {
        managed: true,
        categories: ['Aglit', 'Security', 'Moderation'],
      },
    },
  },
  {
    id: DEFAULT_BROWSER_PROFILE_IDS.MYRA_PERSONALIZATION_RESTRICTED,
    slug: 'myra-personalization-only',
    name: 'Myra Personalization Sites Only',
    description:
      'Restrict browser access for Myra personalization workflows to approved image, music, food, news, and required login domains.',
    version: 9,
    settings: {
      securitySettings: {
        allowedOrigins: [
          'https://instagram.com/*',
          'https://www.instagram.com/*',
          'https://*.instagram.com/*',
          'https://facebook.com/*',
          'https://www.facebook.com/*',
          'https://m.facebook.com/*',
          'https://*.facebook.com/*',
          'https://linkedin.com/*',
          'https://www.linkedin.com/*',
          'https://*.linkedin.com/*',
          'https://tiktok.com/*',
          'https://www.tiktok.com/*',
          'https://*.tiktok.com/*',
          'https://threads.net/*',
          'https://www.threads.net/*',
          'https://*.threads.net/*',
          'https://reddit.com/*',
          'https://www.reddit.com/*',
          'https://*.reddit.com/*',
          'https://spotify.com/*',
          'https://open.spotify.com/*',
          'https://*.spotify.com/*',
          'https://chatgpt.com/*',
          'https://*.chatgpt.com/*',
          'https://openai.com/*',
          'https://*.openai.com/*',
          'https://auth.openai.com/*',
          'https://*.oaistatic.com/*',
          'https://*.oaiusercontent.com/*',
          'https://grok.com/*',
          'https://*.grok.com/*',
          'https://accounts.x.ai/*',
          'https://*.x.ai/*',
          'https://suno.com/*',
          'https://*.suno.com/*',
          'https://*.suno.ai/*',
          'https://gemini.google.com/*',
          'https://*.google.com/*',
          'https://notion.so/*',
          'https://www.notion.so/*',
          'https://*.notion.so/*',
          'https://api.notion.com/*',
          'https://mcp.notion.com/*',
          'https://udio.com/*',
          'https://*.udio.com/*',
          'https://tad.ai/*',
          'https://*.tad.ai/*',
          'https://yelp.com/*',
          'https://*.yelp.com/*',
          'https://*.yelpcdn.com/*',
          'https://doordash.com/*',
          'https://*.doordash.com/*',
          'https://*.cdn4dd.com/*',
          'https://weather.com/*',
          'https://*.weather.com/*',
          'https://youtube.com/*',
          'https://www.youtube.com/*',
          'https://m.youtube.com/*',
          'https://music.youtube.com/*',
          'https://youtu.be/*',
          'https://*.ytimg.com/*',
          'https://*.googlevideo.com/*',
          ...MYRA_NEWS_ALLOWED_ORIGINS,
          'https://*.nyt.com/*',
          'https://*.wsj.net/*',
          'https://*.guim.co.uk/*',
          'https://*.bbc.co.uk/*',
          'https://*.bbcstatic.com/*',
          'https://accounts.google.com/*',
          'https://www.google.com/*',
          'https://*.googleapis.com/*',
          'https://*.gstatic.com/*',
          'https://*.googleusercontent.com/*',
          'http://127.0.0.1:49117/*',
          'http://localhost:49117/*',
          'http://127.0.0.1:49217/*',
          'http://localhost:49217/*',
        ],
      },
      metadata: {
        managed: true,
        categories: ['System', 'Personalization'],
      },
      sessionOptions: {
        mode: 'real',
      },
    },
  },
] as const;

export const MANAGED_BROWSER_PROFILE_DEFINITIONS = MANAGED_BROWSER_PROFILES;
