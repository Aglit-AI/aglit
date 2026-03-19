import { DEFAULT_BROWSER_APP_BUNDLE_IDS, type DesktopAppProfile } from '@aglit-ai/types';
import { TEMPLATE_PROFILE_IDS } from './profile-ids.js';

const TIMESTAMP = '2026-02-27T00:00:00.000Z';

export const DESKTOP_APP_PROFILES: DesktopAppProfile[] = [
  {
    id: TEMPLATE_PROFILE_IDS.desktopBrowserOnly,
    name: 'Template Browser-Only Desktop Access',
    description: 'Template desktop profile restricted to browser apps.',
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
    isActive: true,
    isDefault: false,
    version: 1,
    settings: {
      securitySettings: {
        allowedAppIds: [...DEFAULT_BROWSER_APP_BUNDLE_IDS],
      },
      metadata: {
        managed: false,
        slug: 'template-browser-only',
        categories: ['Template'],
      },
    },
  },
];

export const TEMPLATE_DESKTOP_APP_PROFILES = DESKTOP_APP_PROFILES;
