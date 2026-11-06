import { SPECIAL_RISK_AGENTS } from './agents/index';
import { TEMPLATE_CLOUDFLARE_SECURITY_AGENT } from './agents/cloudflare-security-agent';
import { CONVENTIONS } from './conventions/index';
import { BROWSER_PROFILES, CONTAINER_PROFILES, DESKTOP_APP_PROFILES } from './profiles/index';
import { TASKS } from './tasks/index';
import { CUSTOM_TOOLS } from './tools/index';
import type { AglitRepoPackageManifest } from './types';

export const PACKAGE_MANIFEST: AglitRepoPackageManifest = {
  slug: 'template-workspace',
  displayName: 'Template Aglit Package',
  companyId: 'example.com',
  companyName: 'Example Company',
  primaryAssistantEmployeeId: 'template-cloudflare-security-agent',
  primaryAssistantName: 'Ethan',
  primaryAssistantShortDescription: TEMPLATE_CLOUDFLARE_SECURITY_AGENT.shortDescription,
  primaryAssistantExamplePhrases: TEMPLATE_CLOUDFLARE_SECURITY_AGENT.examplePhrases
    ?.map(example => example.phrase)
    .filter((phrase): phrase is string => typeof phrase === 'string' && phrase.trim().length > 0),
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
