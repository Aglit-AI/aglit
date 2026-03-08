import type { AglitRepoPackageManifest } from '@aglit-ai/template-aglit';
import { MERIDIAN_AGLIT_CONVENTIONS } from './conventions/index.js';
import { MERIDIAN_TASKS } from './tasks/index.js';
import { MERIDIAN_CUSTOM_TOOLS } from './tools/index.js';
import { MERIDIAN_WIDGETS } from './widgets/index.js';
import {
  MERIDIAN_BROWSER_PROFILES,
  MERIDIAN_CONTAINER_PROFILES,
  MERIDIAN_DESKTOP_APP_PROFILES,
} from './profiles/index.js';
import { MERIDIAN_AGENTS, MERIDIAN_LUCAS_AGENT, MERIDIAN_LUCAS_AGENT_ID } from './agents/index.js';

export const MERIDIAN_AGLIT_PACKAGE: AglitRepoPackageManifest = {
  slug: 'meridian-ai-aglit',
  displayName: 'Meridian',
  companyId: 'meridian.ai',
  companyName: 'Longitude Labs',
  companyLogoUrl: 'https://www.meridian.ai/favicons/fav-256.png',
  primaryAssistantAgentId: MERIDIAN_LUCAS_AGENT_ID,
  primaryAssistantName: 'Lucas (Meridian)',
  primaryAssistantShortDescription: MERIDIAN_LUCAS_AGENT.shortDescription,
  primaryAssistantExamplePhrases: MERIDIAN_LUCAS_AGENT.examplePhrases
    ?.map(example => example.phrase)
    .filter((phrase): phrase is string => typeof phrase === 'string' && phrase.trim().length > 0),
  organizationId: 'meridian-ai',
  organizationName: 'Meridian AI',
  teamId: 'default-team',
  teamName: 'Default Team',
  conventions: MERIDIAN_AGLIT_CONVENTIONS,
  resources: {
    agents: MERIDIAN_AGENTS,
    tasks: MERIDIAN_TASKS,
    customTools: MERIDIAN_CUSTOM_TOOLS,
    widgets: MERIDIAN_WIDGETS,
    browserProfiles: MERIDIAN_BROWSER_PROFILES,
    containerProfiles: MERIDIAN_CONTAINER_PROFILES,
    desktopAppProfiles: MERIDIAN_DESKTOP_APP_PROFILES,
  },
};

export default MERIDIAN_AGLIT_PACKAGE;
