import { ROOT_GENERAL_SKILLS } from '@aglit-ai/root-workspace';
import { DEFAULT_BROWSER_PROFILE_IDS, MANAGED_BROWSER_PROFILE_DEFINITIONS } from '@aglit-ai/types';

import { GIZMO_AGENT } from './agents/gizmo';
import { GROK_AGENT } from './agents/grok';
import {
  MYRA_PERSONALIZATION_AGENT,
  MYRA_PERSONALIZATION_PROFILES,
} from './agents/myra-personalization';
import { ROOT_AGENT, ROOT_AGENT_ID, ROOT_AGENT_PROFILES } from './agents/root-agent';
import { TASK_RUNNER_AGENT, TASK_RUNNER_PROFILES } from './agents/task-runner';
import { DEFAULT_WORKSPACE_TASKS } from './tasks/index';
import { MYRA_CUSTOM_TOOLS } from './tools/myra-tools';
import { ROOT_AGENT_CUSTOM_TOOLS } from './tools/root-agent-tools';

type ResourceWithId = {
  id: string;
};

const resolveManagedBrowserProfile = (id: string) => {
  const found = MANAGED_BROWSER_PROFILE_DEFINITIONS.find(profile => profile.id === id);
  if (!found) {
    throw new Error(`Missing required managed browser profile: ${id}`);
  }
  return found;
};

const dedupeById = <T extends ResourceWithId>(entries: T[]): T[] => {
  const seen = new Set<string>();
  const deduped: T[] = [];
  for (const entry of entries) {
    if (!entry?.id || seen.has(entry.id)) {
      continue;
    }
    seen.add(entry.id);
    deduped.push(entry);
  }
  return deduped;
};

export const DEFAULT_WORKSPACE_PACKAGE = {
  slug: 'default-workspace',
  displayName: 'Default Workspace',
  companyId: 'aglit.ai',
  companyName: 'Aglit AI',
  companyLogoUrl: 'assets/company-logo.png',
  primaryAssistantAgentId: ROOT_AGENT_ID,
  primaryAssistantName: ROOT_AGENT.name,
  primaryAssistantShortDescription: ROOT_AGENT.shortDescription,
  primaryAssistantExamplePhrases: ROOT_AGENT.examplePhrases
    ?.map(example => example.phrase)
    .filter((phrase): phrase is string => typeof phrase === 'string' && phrase.trim().length > 0),
  resources: {
    workspaceMemories: [
      {
        id: 'configured-task-credentials',
        content:
          'When a task needs a password or passcode and p1_passwords is available, first use it to look up the credential configured for the exact account on this workspace\'s assigned device. Use website="system" only for the executing VM account. Follow the tool\'s scope and native approval rules; if the credential is absent or the tool is unavailable, ask for that specific missing access. Never copy a secret into workspace memory, chat, logs, or task evidence.',
      },
    ],
    agents: [ROOT_AGENT, GIZMO_AGENT, GROK_AGENT, MYRA_PERSONALIZATION_AGENT, TASK_RUNNER_AGENT],
    tasks: DEFAULT_WORKSPACE_TASKS,
    customTools: [...ROOT_AGENT_CUSTOM_TOOLS, ...MYRA_CUSTOM_TOOLS],
    widgets: [],
    skills: ROOT_GENERAL_SKILLS,
    browserProfiles: dedupeById([
      resolveManagedBrowserProfile(DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX),
      ROOT_AGENT_PROFILES.browserProfile,
      MYRA_PERSONALIZATION_PROFILES.browserProfile,
      TASK_RUNNER_PROFILES.browserProfile,
    ]),
    containerProfiles: [],
    desktopAppProfiles: dedupeById([
      ROOT_AGENT_PROFILES.desktopAppProfile,
      MYRA_PERSONALIZATION_PROFILES.desktopAppProfile,
      TASK_RUNNER_PROFILES.desktopAppProfile,
    ]),
  },
};
