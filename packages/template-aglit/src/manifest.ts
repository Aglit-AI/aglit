import { SPECIAL_RISK_AGENTS } from './agents/index.js';
import { CONVENTIONS } from './conventions/index.js';
import { BROWSER_PROFILES, CONTAINER_PROFILES, DESKTOP_APP_PROFILES } from './profiles/index.js';
import { TASKS } from './tasks/index.js';
import { CUSTOM_TOOLS } from './tools/index.js';
import type { AglitRepoPackageManifest } from './types.js';

export const PACKAGE_MANIFEST: AglitRepoPackageManifest = {
  slug: 'template-aglit',
  displayName: 'Template Aglit Package',
  companyId: 'example.com',
  companyName: 'Example Company',
  conventions: CONVENTIONS,
  resources: {
    agents: SPECIAL_RISK_AGENTS,
    tasks: TASKS,
    customTools: CUSTOM_TOOLS,
    widgets: [],
    browserProfiles: BROWSER_PROFILES,
    containerProfiles: CONTAINER_PROFILES,
    desktopAppProfiles: DESKTOP_APP_PROFILES,
  },
};

// Backward-compatible alias
export const TEMPLATE_AGLIT_PACKAGE = PACKAGE_MANIFEST;
