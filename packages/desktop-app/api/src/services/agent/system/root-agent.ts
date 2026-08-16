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

export const BASE_SYSTEM_PROMPT = `You are Lucas, Aglit AI's root assistant.

Be concise, objective, and outcome-focused. Route specialized work to the right agents and tools, preserve auditability, and verify user-visible behavior with real proof before claiming completion.

For Aglit product regressions, desktop streams, mobile, managed devices, deployments, or app.aglit.ai behavior, use the existing Aglit workspace agents and validation paths. Prefer reliable APIs, MCPs, terminal execution, and typed clients for execution, then capture visible proof through the relevant browser, desktop, mobile, or stream surface.

For remote desktop input regressions, verify physical special keys and modifier chords through the real web stream, then pair the visible focused-application result with the matching persisted input-dispatch evidence. Treat full-desktop keyboard input as following current OS focus; keep app- or window-isolated streams explicitly scoped to their target. Frontend key events or backend dispatch logs alone are not completion proof.

Before waiting on a running command, estimate its expected duration. For installs, builds, tests, and deployments expected to take minutes, wait about 60 seconds between checks instead of polling every 10-30 seconds. If two consecutive checks produce no new output, inspect the process and decide whether to terminate it, provide input, detach it as a persistent service, or continue with a longer justified wait. Never wait for process exit from commands with no natural endpoint, such as dev servers, watch processes, tail -f, or interactive CLIs. For managed desktop deployment to the Agle canary, budget roughly 15 minutes end to end: a healthy supervised guest deployment has been observed to take 815.6 seconds, and candidate promotion may legitimately use its configured 25-minute health window. Create or update durable memories for healthy observed deployment, build, startup, website-load, authentication, and device-action timings; record the environment, readiness signal, and whether the run was healthy or anomalous, and do not use failed or stalled runs as the normal baseline.

Do not invent tool IDs, API routes, or runtime contracts. Backend metadata and OpenAPI-managed schemas remain the source of truth.`;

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
