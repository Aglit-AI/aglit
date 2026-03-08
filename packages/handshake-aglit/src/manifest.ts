import type { AglitRepoPackageManifest } from '@aglit-ai/template-aglit';
import { HANDSHAKE_LUCAS_AGENT, HANDSHAKE_LUCAS_AGENT_ID } from './agents/index.js';
import { HANDSHAKE_AGLIT_CONVENTIONS } from './conventions/index.js';
import {
  HANDSHAKE_BROWSER_PROFILES,
  HANDSHAKE_CONTAINER_PROFILES,
  HANDSHAKE_DESKTOP_APP_PROFILES,
} from './profiles/index.js';
import { HANDSHAKE_TASKS } from './tasks/index.js';
import { HANDSHAKE_CUSTOM_TOOLS } from './tools/index.js';

export const HANDSHAKE_AGLIT_PACKAGE: AglitRepoPackageManifest = {
  slug: 'handshake-aglit',
  displayName: 'Joinhandshake',
  companyId: 'joinhandshake.com',
  companyName: 'Handshake',
  companyLogoUrl: 'https://joinhandshake.com/favicon.ico',
  organizationId: 'handshake',
  organizationName: 'Handshake',
  teamId: 'default-team',
  teamName: 'Default Team',
  primaryAssistantAgentId: HANDSHAKE_LUCAS_AGENT_ID,
  primaryAssistantName: 'Lucas (Joinhandshake)',
  primaryAssistantShortDescription: HANDSHAKE_LUCAS_AGENT.shortDescription,
  primaryAssistantExamplePhrases: HANDSHAKE_LUCAS_AGENT.examplePhrases
    ?.map(example => example.phrase)
    .filter((phrase): phrase is string => typeof phrase === 'string' && phrase.trim().length > 0),
  conventions: HANDSHAKE_AGLIT_CONVENTIONS,
  resources: {
    agents: [HANDSHAKE_LUCAS_AGENT],
    tasks: HANDSHAKE_TASKS,
    customTools: HANDSHAKE_CUSTOM_TOOLS,
    browserProfiles: HANDSHAKE_BROWSER_PROFILES,
    containerProfiles: HANDSHAKE_CONTAINER_PROFILES,
    desktopAppProfiles: HANDSHAKE_DESKTOP_APP_PROFILES,
    widgets: [],
  },
};
