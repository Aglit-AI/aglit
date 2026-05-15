import type { AglitRepoPackageManifest } from '@aglit-ai/template-workspace';
import {
  AGLIT_AGLE_AGENT,
  AGLIT_DWIGHT_AGENT,
  AGLIT_GILFOYLE_AGENT,
  AGLIT_LUCAS_AGENT,
} from './agents/index';
import { AGLIT_AGLIT_CONVENTIONS } from './conventions/index';
import {
  AGLIT_BROWSER_PROFILES,
  AGLIT_CONTAINER_PROFILES,
  AGLIT_DESKTOP_APP_PROFILES,
} from './profiles/index';
import { AGLIT_TASKS } from './tasks/index';
import { AGLIT_CUSTOM_TOOLS } from './tools/index';
import { AGLIT_WIDGETS } from './widgets/index';
import { AGLIT_AGENT_OVERRIDES } from './agent-overrides';

export const AGLIT_AGLIT_PACKAGE: AglitRepoPackageManifest = {
  slug: 'aglit-workspace',
  displayName: 'Aglit',
  companyId: 'aglit.ai',
  companyName: 'Aglit AI',
  companyLogoUrl: 'assets/company-logo.png',
  primaryAssistantAgentId: 'aglit-lucas-agent',
  primaryAssistantName: 'Lucas',
  primaryAssistantShortDescription: AGLIT_LUCAS_AGENT.shortDescription,
  primaryAssistantExamplePhrases: AGLIT_LUCAS_AGENT.examplePhrases
    ?.map(example => example.phrase)
    .filter((phrase): phrase is string => typeof phrase === 'string' && phrase.trim().length > 0),
  conventions: AGLIT_AGLIT_CONVENTIONS,
  resources: {
    agents: [AGLIT_LUCAS_AGENT, AGLIT_AGLE_AGENT, AGLIT_DWIGHT_AGENT, AGLIT_GILFOYLE_AGENT],
    tasks: AGLIT_TASKS,
    customTools: AGLIT_CUSTOM_TOOLS,
    agentOverrides: AGLIT_AGENT_OVERRIDES,
    widgets: AGLIT_WIDGETS,
    browserProfiles: AGLIT_BROWSER_PROFILES,
    containerProfiles: AGLIT_CONTAINER_PROFILES,
    desktopAppProfiles: AGLIT_DESKTOP_APP_PROFILES,
  },
};
