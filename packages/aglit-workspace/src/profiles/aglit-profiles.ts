import type { BrowserProfile, DesktopAppProfile, TerminalProfile } from '@aglit-ai/types';
import {
  DEFAULT_BROWSER_APP_BUNDLE_IDS,
  DEFAULT_BROWSER_PROFILE_IDS,
  DEFAULT_DESKTOP_APP_PROFILE_IDS,
  DEFAULT_TERMINAL_PROFILE_IDS,
} from '@aglit-ai/types';

const AGLIT_TIMESTAMP = '2026-02-27T00:00:00.000Z';

export const AGLIT_PROFILE_IDS = {
  fullInternetBrowser: DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX,
  cloudflareBrowser: 'browser-profile-aglit-cloudflare-restricted',
  redditBrowser: 'browser-profile-aglit-reddit-restricted',
  fullTerminal: DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX,
  sharedContainer: 'terminal-profile-aglit-container-sandbox',
  fullDesktop: DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP,
  browserOnlyDesktop: 'desktop-app-profile-aglit-browser-only',
} as const;

export const AGLIT_BROWSER_PROFILES: BrowserProfile[] = [
  {
    id: AGLIT_PROFILE_IDS.fullInternetBrowser,
    name: 'Full Internet Access',
    description: 'Full internet access with no restrictions.',
    createdAt: AGLIT_TIMESTAMP,
    updatedAt: AGLIT_TIMESTAMP,
    isActive: true,
    isDefault: false,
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
    id: AGLIT_PROFILE_IDS.cloudflareBrowser,
    name: 'Aglit Cloudflare + Linear Only',
    description:
      'Restrict browser access for Cloudflare security workflows to Cloudflare and Linear only.',
    createdAt: AGLIT_TIMESTAMP,
    updatedAt: AGLIT_TIMESTAMP,
    isActive: true,
    isDefault: false,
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
        managed: false,
        slug: 'aglit-cloudflare-restricted',
        categories: ['Aglit', 'Security', 'Operations'],
      },
    },
  },
  {
    id: AGLIT_PROFILE_IDS.redditBrowser,
    name: 'Aglit Reddit Only',
    description: 'Restrict browser access for moderation workflows to Reddit only.',
    createdAt: AGLIT_TIMESTAMP,
    updatedAt: AGLIT_TIMESTAMP,
    isActive: true,
    isDefault: false,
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
        managed: false,
        slug: 'aglit-reddit-only',
        categories: ['Aglit', 'Security', 'Moderation'],
      },
    },
  },
];

export const AGLIT_CONTAINER_PROFILES: TerminalProfile[] = [
  {
    id: AGLIT_PROFILE_IDS.fullTerminal,
    name: 'Full Terminal Access',
    description: 'Full terminal access with no restrictions. Use with caution.',
    createdAt: AGLIT_TIMESTAMP,
    isActive: true,
    settings: {
      metadata: {
        managed: true,
        categories: ['System'],
      },
    },
  },
  {
    id: AGLIT_PROFILE_IDS.sharedContainer,
    name: 'Aglit Container Sandbox',
    description: 'Containerized terminal profile for Aglit internal agents.',
    createdAt: AGLIT_TIMESTAMP,
    isActive: true,
    settings: {
      securitySettings: {
        executionMode: 'container',
        containerRuntime: 'docker',
        allowedReadDirectories: ['${session}', '/tmp'],
        allowedWriteDirectories: ['${session}', '/tmp'],
        allowedCommands: ['ls', 'cat', 'echo', 'pwd', 'cd', 'rg', 'node', 'pnpm', 'git'],
        networkAccess: 'proxy',
      },
      metadata: {
        managed: false,
        slug: 'aglit-container-sandbox',
        categories: ['Aglit'],
      },
    },
  },
];

export const AGLIT_DESKTOP_APP_PROFILES: DesktopAppProfile[] = [
  {
    id: AGLIT_PROFILE_IDS.fullDesktop,
    name: 'All Apps & Desktop Access',
    description: 'Allows interacting with any macOS application and the raw desktop.',
    createdAt: AGLIT_TIMESTAMP,
    updatedAt: AGLIT_TIMESTAMP,
    isActive: true,
    isDefault: false,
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
    id: AGLIT_PROFILE_IDS.browserOnlyDesktop,
    name: 'Aglit Browser-Only Desktop Access',
    description: 'Restrict desktop automation to browser applications for internal web workflows.',
    createdAt: AGLIT_TIMESTAMP,
    updatedAt: AGLIT_TIMESTAMP,
    isActive: true,
    isDefault: false,
    version: 1,
    settings: {
      securitySettings: {
        allowedAppIds: [...DEFAULT_BROWSER_APP_BUNDLE_IDS],
      },
      metadata: {
        managed: false,
        slug: 'aglit-browser-only',
        categories: ['Aglit'],
      },
    },
  },
];
