import type { AglitRepoPackageManifest } from './template-types';
import {
  AGLIT_AGLE_AGENT,
  AGLIT_BASE_AGENT_ID,
  AGLIT_BASE_AGENT_NAME,
} from './agents/aglit-agle-agent';

/**
 * Static Aglit workspace identity.
 *
 * Device identity, routing, access, rollout, and platform metadata belong to the managed-device
 * registry. The user-facing agent name is the managed device name; this package only supplies the
 * stable agent record and its shared base system prompt.
 */
export const AGLIT_AGLIT_PACKAGE: AglitRepoPackageManifest = {
  workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
  slug: 'aglit-workspace',
  displayName: 'Aglit',
  taskIdPrefix: 'AGLE',
  companyId: 'aglit.ai',
  companyName: 'Aglit AI',
  companyLogoUrl: 'assets/company-logo.png',
  primaryAssistantAgentId: AGLIT_BASE_AGENT_ID,
  primaryAssistantName: AGLIT_BASE_AGENT_NAME,
  primaryAssistantShortDescription: AGLIT_AGLE_AGENT.shortDescription,
  resources: {
    agents: [AGLIT_AGLE_AGENT],
    tasks: [],
    customTools: [],
    widgets: [],
    browserProfiles: [],
    containerProfiles: [],
    desktopAppProfiles: [],
  },
};
