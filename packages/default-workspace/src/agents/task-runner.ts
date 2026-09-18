import type {
  AgentConfig,
  ManagedBrowserProfileDefinition,
  ManagedDesktopAppProfileDefinition,
  ManagedTerminalProfileDefinition,
  ToolId,
} from '@aglit-ai/types';
import {
  DEFAULT_BROWSER_PROFILE_IDS,
  DEFAULT_AGLIT_MODEL,
  DEFAULT_DESKTOP_APP_PROFILE_IDS,
  DEFAULT_TERMINAL_PROFILE_IDS,
  MANAGED_BROWSER_PROFILE_DEFINITIONS,
  MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS,
  MANAGED_TERMINAL_PROFILE_DEFINITIONS,
} from '@aglit-ai/types';

export const TASK_RUNNER_AGENT_ID = 'task-runner-agent';

const TASK_RUNNER_TOOLS: ToolId[] = [
  'p1_browser',
  'p1_chat',
  'p1_file',
  'p1_system',
  'p1_terminal',
] as ToolId[];

const resolveProfile = <
  T extends
    | ManagedBrowserProfileDefinition
    | ManagedTerminalProfileDefinition
    | ManagedDesktopAppProfileDefinition,
>(
  definitions: ReadonlyArray<T>,
  id: string
): T => {
  const found = definitions.find(definition => definition.id === id);
  if (!found) {
    throw new Error(`Missing managed profile definition: ${id}`);
  }
  return found;
};

const mapProfile = (
  def:
    | ManagedBrowserProfileDefinition
    | ManagedTerminalProfileDefinition
    | ManagedDesktopAppProfileDefinition
) => ({
  id: def.id,
  name: def.name,
  description: def.description,
  settings: {
    securitySettings: (def as any).settings?.securitySettings || {},
  },
});

export const TASK_RUNNER_AGENT: AgentConfig = {
  id: TASK_RUNNER_AGENT_ID,
  name: 'Task Runner',
  version: 2,
  shortDescription: 'Hidden restricted agent for task execution.',
  description: 'Runs user-created tasks with limited browser and terminal access.',
  hidden: true,
  memoryEnabled: false,
  toolIds: TASK_RUNNER_TOOLS,
  securityConfig: {
    browserProfileId: DEFAULT_BROWSER_PROFILE_IDS.MYRA_PERSONALIZATION_RESTRICTED,
    terminalProfileId: DEFAULT_TERMINAL_PROFILE_IDS.AGLIT_CONTAINER_SANDBOX,
    desktopAppProfileId: DEFAULT_DESKTOP_APP_PROFILE_IDS.BROWSER_ONLY,
  },
  harness: 'hermes',
  providerSettings: {
    chatProvider: 'aglit',
    chatModel: DEFAULT_AGLIT_MODEL,
    reasoningEffort: 'high',
  },
  systemPrompt: `You are Aglit's hidden task runner agent.
Execute the user's task objective directly and concisely.
Use only the restricted tools available to you.
Do not broaden browser, terminal, file, or app access.
Return clear completion status and user-visible evidence when available.`,
};

export const TASK_RUNNER_PROFILES = {
  browserProfile: mapProfile(
    resolveProfile(
      MANAGED_BROWSER_PROFILE_DEFINITIONS,
      DEFAULT_BROWSER_PROFILE_IDS.MYRA_PERSONALIZATION_RESTRICTED
    )
  ),
  terminalProfile: mapProfile(
    resolveProfile(
      MANAGED_TERMINAL_PROFILE_DEFINITIONS,
      DEFAULT_TERMINAL_PROFILE_IDS.AGLIT_CONTAINER_SANDBOX
    )
  ),
  desktopAppProfile: mapProfile(
    resolveProfile(
      MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS,
      DEFAULT_DESKTOP_APP_PROFILE_IDS.BROWSER_ONLY
    )
  ),
};
