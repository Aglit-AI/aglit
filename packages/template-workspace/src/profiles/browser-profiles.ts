import type { BrowserProfile } from '@aglit-ai/types';
import { TEMPLATE_PROFILE_IDS } from './profile-ids.js';

const TIMESTAMP = '2026-02-27T00:00:00.000Z';

export const BROWSER_PROFILES: BrowserProfile[] = [
  {
    id: TEMPLATE_PROFILE_IDS.cloudflareBrowser,
    name: 'Template Cloudflare + Linear Restricted Browser',
    description: 'Isolated browser profile for high-risk Cloudflare triage with Linear ticketing.',
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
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
        slug: 'template-cloudflare-restricted',
        categories: ['Template', 'Security', 'Operations'],
      },
    },
  },
  {
    id: TEMPLATE_PROFILE_IDS.redditBrowser,
    name: 'Template Reddit Restricted Browser',
    description: 'Isolated browser profile for high-risk Reddit moderation workflows.',
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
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
        slug: 'template-reddit-restricted',
        categories: ['Template', 'Security', 'Moderation'],
      },
    },
  },
];

export const TEMPLATE_BROWSER_PROFILES = BROWSER_PROFILES;
