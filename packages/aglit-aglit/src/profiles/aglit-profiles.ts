import type { BrowserProfile, DesktopAppProfile, TerminalProfile } from '@aglit-ai/types';
import { DEFAULT_BROWSER_APP_BUNDLE_IDS } from '@aglit-ai/types';

const AGLIT_TIMESTAMP = '2026-02-27T00:00:00.000Z';

export const AGLIT_PROFILE_IDS = {
  marketingBrowser: 'browser-profile-aglit-marketing-restricted',
  redditBrowser: 'browser-profile-aglit-reddit-restricted',
  sharedContainer: 'terminal-profile-aglit-container-sandbox',
  browserOnlyDesktop: 'desktop-app-profile-aglit-browser-only',
} as const;

export const AGLIT_BROWSER_PROFILES: BrowserProfile[] = [
  {
    id: AGLIT_PROFILE_IDS.marketingBrowser,
    name: 'Aglit Marketing Sites Only',
    description:
      'Restrict browser access for marketing workflows to Gemini, ChatGPT, XAI/Grok, and Kling domains.',
    createdAt: AGLIT_TIMESTAMP,
    updatedAt: AGLIT_TIMESTAMP,
    isActive: true,
    isDefault: false,
    version: 1,
    settings: {
      securitySettings: {
        allowedOrigins: [
          'https://gemini.google.com/*',
          'https://chatgpt.com/*',
          'https://x.com/*',
          'https://grok.com/*',
          'https://x.ai/*',
          'https://klingai.com/*',
          'https://app.klingai.com/*',
        ],
      },
      metadata: {
        managed: false,
        slug: 'aglit-marketing-restricted',
        categories: ['Aglit', 'Marketing'],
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
        allowedOrigins: ['https://www.reddit.com/*', 'https://reddit.com/*'],
      },
      metadata: {
        managed: false,
        slug: 'aglit-reddit-only',
        categories: ['Aglit', 'Moderation'],
      },
    },
  },
];

export const AGLIT_CONTAINER_PROFILES: TerminalProfile[] = [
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
