import type { BrowserProfile } from '@aglit-ai/types';

const TEMPLATE_TIMESTAMP = '2026-02-27T00:00:00.000Z';

export const TEMPLATE_BROWSER_PROFILES: BrowserProfile[] = [
  {
    id: 'browser-profile-template-restricted',
    name: 'Template Restricted Browser',
    description: 'Template browser profile with a strict site allowlist.',
    createdAt: TEMPLATE_TIMESTAMP,
    updatedAt: TEMPLATE_TIMESTAMP,
    isActive: true,
    isDefault: false,
    version: 1,
    settings: {
      securitySettings: {
        allowedOrigins: ['https://example.com/*', 'https://docs.example.com/*'],
      },
      metadata: {
        managed: false,
        slug: 'template-restricted',
        categories: ['Template'],
      },
    },
  },
];
