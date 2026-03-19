import type { AglitRepoPackageManifest } from '@aglit-ai/template-workspace';
import {
  AGLIT_ANA_AGENT,
  AGLIT_AGLE_AGENT,
  AGLIT_CLOUDFLARE_SECURITY_AGENT,
  AGLIT_GIZMO_AGENT,
  AGLIT_LUCAS_AGENT,
  AGLIT_REDDIT_MODERATION_AGENT,
} from './agents/index.js';
import { AGLIT_AGLIT_CONVENTIONS } from './conventions/index.js';
import {
  AGLIT_BROWSER_PROFILES,
  AGLIT_CONTAINER_PROFILES,
  AGLIT_DESKTOP_APP_PROFILES,
} from './profiles/index.js';
import { AGLIT_TASKS } from './tasks/index.js';
import { AGLIT_CUSTOM_TOOLS } from './tools/index.js';
import { AGLIT_WIDGETS } from './widgets/index.js';
import { AGLIT_AGENT_OVERRIDES } from './agent-overrides.js';

export const AGLIT_AGLIT_PACKAGE: AglitRepoPackageManifest = {
  slug: 'aglit-workspace',
  displayName: 'Aglit',
  companyId: 'aglit.ai',
  companyName: 'Aglit AI',
  companyLogoUrl: 'assets/company-logo.png',
  primaryAssistantAgentId: 'aglit-agle-agent',
  primaryAssistantName: 'Agle',
  primaryAssistantShortDescription: AGLIT_AGLE_AGENT.shortDescription,
  primaryAssistantExamplePhrases: AGLIT_AGLE_AGENT.examplePhrases
    ?.map(example => example.phrase)
    .filter((phrase): phrase is string => typeof phrase === 'string' && phrase.trim().length > 0),
  conventions: AGLIT_AGLIT_CONVENTIONS,
  resources: {
    agents: [
      AGLIT_CLOUDFLARE_SECURITY_AGENT,
      AGLIT_REDDIT_MODERATION_AGENT,
      AGLIT_ANA_AGENT,
      AGLIT_LUCAS_AGENT,
      AGLIT_GIZMO_AGENT,
      AGLIT_AGLE_AGENT,
    ],
    tasks: AGLIT_TASKS,
    customTools: AGLIT_CUSTOM_TOOLS,
    agentOverrides: AGLIT_AGENT_OVERRIDES,
    widgets: AGLIT_WIDGETS,
    browserProfiles: AGLIT_BROWSER_PROFILES,
    containerProfiles: AGLIT_CONTAINER_PROFILES,
    desktopAppProfiles: AGLIT_DESKTOP_APP_PROFILES,
  },
};
