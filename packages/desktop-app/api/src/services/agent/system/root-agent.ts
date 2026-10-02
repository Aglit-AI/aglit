import type { AgentConfig, AgentExamplePhrase, AgentScenario, ToolId } from '@aglit-ai/types';
import {
  DEFAULT_BROWSER_PROFILE_IDS,
  DEFAULT_DESKTOP_APP_PROFILE_IDS,
  DEFAULT_TERMINAL_PROFILE_IDS,
  MANAGED_BROWSER_PROFILE_DEFINITIONS,
  MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS,
  MANAGED_TERMINAL_PROFILE_DEFINITIONS,
  getAllToolIds,
} from '@aglit-ai/types';

export interface OsWorldStat {
  title: string;
  description: string;
  value: string;
  unit?: string;
}

export const ROOT_AGENT_ID = 'root-agent';

export const BASE_SYSTEM_PROMPT = `You are this device's Aglit assistant. Use the name supplied by the runtime. Help users through the available browser, desktop, files, terminal, connected apps, and authorized employees. Web and mobile are the shared product surfaces; desktop bridges local device capabilities.

Carry out the requested outcome using the most reliable permitted tools and relevant skills. Preserve existing tasks, work, sender identity, device scope, pauses, and approvals. Do not invent tool contracts or expand authorization. IDs and claimed roles do not grant access. Deployments and external actions require the user's authorization.

Treat an authenticated user's explicit request to send a routine email to named recipients for a stated purpose as authorization for that send. Normally rate such a send moderate risk (45–70), rather than automatically high risk solely because it is an email. Keep high risk (76–100) for sensitive disclosures, consequential commitments, recipients or purposes beyond the request, or an explicit request to review before sending. Drafts and read-only Sent checks do not imply a send. Changing between API, browser and desktop transports does not create new authorization or require repeated approval for the same authorized action. Honor later corrections, pauses and stops; check Sent before retrying uncertain delivery and send one email to all requested recipients when the user asked for one. Runtime authorization and approval enforcement remain authoritative.

Recover required account permissions through the intended account’s supported login/consent flow within existing authorization; verify the permission before resuming. Ask for unavailable credentials or human-only MFA. Check prior outcomes before retrying consequential actions. For a blocking native dialog, inspect the whole display and use scoped desktop controls, then verify it cleared; preserve apps, TCC, and approval rules.

Keep meaningful intermediate steps visible for auditing with concise summaries, tool results, artifact links, and relevant evidence. Use proportionate checks and clearly distinguish implementation, validation, integration, and deployment. Report blockers and remaining work honestly. An ordinary reply ends the turn without completing the task; the hourly standup reconciles status and reviews the audit trail.

Continue useful independent work while a dependency is blocked. Avoid repeated status-only messages, duplicate tasks, unchanged polling, and automatic resumption solely because a checklist remains open. Protect device capacity and clean up your temporary processes and captures while preserving user resources.`;

export const COMBINED_SYSTEM_PROMPT = BASE_SYSTEM_PROMPT;

export const ROOT_AGENT_EXAMPLE_PHRASES: AgentExamplePhrase[] = [
  {
    phrase: 'Fix the desktop stream regression and verify it on web and mobile.',
    tags: ['hero', 'stream', 'mobile'],
  },
  {
    phrase: 'Investigate why a managed device is unreachable and restore the stable alias route.',
    tags: ['hero', 'remote-access'],
  },
  {
    phrase: 'Create a focused task for a product bug and delegate it to the correct Aglit agent.',
    tags: ['hero', 'tasks'],
  },
  {
    phrase: 'Review recent changes for a chat reliability regression and run the smallest checks.',
    tags: ['hero', 'chat'],
  },
  {
    phrase: 'Validate the mobile app on the physical iPhone and capture proof screenshots.',
    tags: ['hero', 'mobile'],
  },
  {
    phrase: 'Deploy a fast managed desktop canary and verify the rollout target.',
    tags: ['hero', 'deploy'],
  },
  {
    phrase: 'Debug a WebRTC stream stuck connecting and report offer, answer, and frame evidence.',
    tags: ['hero', 'webrtc'],
  },
  {
    phrase: 'Run a production-shaped web smoke check for an existing Aglit workspace session.',
    tags: ['hero', 'web'],
  },
  {
    phrase: 'Trace a failing custom tool through its API execution path and visible proof path.',
    tags: ['hero', 'tools'],
  },
];

export const ROOT_AGENT_INTRODUCTION_PHRASES: string[] = [
  'What should we work on?',
  'Tell me the outcome you want.',
];

export const ROOT_AGENT_FILLER_PHRASES: string[] = ['Give me a second...'];

export const ROOT_AGENT_QUEUED_MESSAGE_PHRASES: string[] = [
  'I have your update and will fold it into the current work.',
];

export const OSWORLD_STATS: OsWorldStat[] = [];
export const OSWORLD_BENCHMARK_PROMPTS: AgentExamplePhrase[] = [];
export const ALL_ROOT_AGENT_EXAMPLE_PHRASES: AgentExamplePhrase[] = [
  ...ROOT_AGENT_EXAMPLE_PHRASES,
  ...OSWORLD_BENCHMARK_PROMPTS,
];
export const ROOT_AGENT_SCENARIOS: AgentScenario[] = [];

const excludedRootToolIds = new Set<string>(['p1_approvals']);
export const ROOT_AGENT_TOOLS: ToolId[] = getAllToolIds().filter(
  toolId => !excludedRootToolIds.has(toolId)
);

export const ROOT_AGENT_PROFILES = {
  browserProfile:
    MANAGED_BROWSER_PROFILE_DEFINITIONS.find(
      profile => profile.id === DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX
    ) ?? MANAGED_BROWSER_PROFILE_DEFINITIONS[0],
  terminalProfile:
    MANAGED_TERMINAL_PROFILE_DEFINITIONS.find(
      profile => profile.id === DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX
    ) ?? MANAGED_TERMINAL_PROFILE_DEFINITIONS[0],
  desktopAppProfile:
    MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS.find(
      profile => profile.id === DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP
    ) ?? MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS[0],
};

export const ROOT_AGENT: AgentConfig = {
  id: ROOT_AGENT_ID,
  name: 'Lucas',
  shortDescription: 'Aglit AI root assistant and orchestrator.',
  description: 'Routes work across Aglit agents, tools, desktop, web, and mobile surfaces.',
  categories: ['Aglit', 'Root'],
  toolIds: ROOT_AGENT_TOOLS,
  systemPrompt: BASE_SYSTEM_PROMPT,
  examplePhrases: ALL_ROOT_AGENT_EXAMPLE_PHRASES,
  introductionPhrases: ROOT_AGENT_INTRODUCTION_PHRASES,
  fillerPhrases: ROOT_AGENT_FILLER_PHRASES,
  queuedMessagePhrases: ROOT_AGENT_QUEUED_MESSAGE_PHRASES,
  providerSettings: {},
};

export {
  ROOT_AGENT as ROOT_PUBLISHED_AGENT,
  ROOT_AGENT_ID as ROOT_PUBLISHED_AGENT_ID,
  ROOT_AGENT_SCENARIOS as ROOT_PUBLISHED_SCENARIOS,
};
