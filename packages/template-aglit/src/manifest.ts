import { TEMPLATE_AGENT } from './agents/template-agent';
import { TEMPLATE_AGLIT_CONVENTIONS } from './conventions/template-conventions';
import { TEMPLATE_BROWSER_PROFILES } from './profiles/template-browser-profiles';
import { TEMPLATE_CONTAINER_PROFILES } from './profiles/template-container-profiles';
import { TEMPLATE_DESKTOP_APP_PROFILES } from './profiles/template-desktop-app-profiles';
import { TEMPLATE_TASKS } from './tasks/template-tasks';
import { TEMPLATE_CUSTOM_TOOLS } from './tools/template-custom-tools';
import type { AglitRepoPackageManifest } from './types';

export const TEMPLATE_AGLIT_PACKAGE: AglitRepoPackageManifest = {
  slug: 'template-aglit',
  displayName: 'Template Aglit Package',
  conventions: TEMPLATE_AGLIT_CONVENTIONS,
  resources: {
    agents: [TEMPLATE_AGENT],
    tasks: TEMPLATE_TASKS,
    customTools: TEMPLATE_CUSTOM_TOOLS,
    browserProfiles: TEMPLATE_BROWSER_PROFILES,
    containerProfiles: TEMPLATE_CONTAINER_PROFILES,
    desktopAppProfiles: TEMPLATE_DESKTOP_APP_PROFILES,
  },
};
