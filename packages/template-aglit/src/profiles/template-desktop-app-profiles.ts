import type { DesktopAppProfile } from '@aglit-ai/types';
import { DEFAULT_BROWSER_APP_BUNDLE_IDS } from '@aglit-ai/types';

const TEMPLATE_TIMESTAMP = '2026-02-27T00:00:00.000Z';

export const TEMPLATE_DESKTOP_APP_PROFILES: DesktopAppProfile[] = [
  {
    id: 'desktop-app-profile-template-browser-only',
    name: 'Template Browser-Only Desktop Access',
    description: 'Template desktop profile restricted to browser apps.',
    createdAt: TEMPLATE_TIMESTAMP,
    updatedAt: TEMPLATE_TIMESTAMP,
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
