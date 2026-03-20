/**
 * Default Workspace Package
 *
 * Contains default workspace agent configurations that can be deployed to the
 * public API for remote access via web and mobile apps.
 */

export {
  CRYPTO_ACCOUNTANT_AGENT,
  CRYPTO_ACCOUNTANT_PROFILE_IDS,
  CRYPTO_ACCOUNTANT_UNSANDBOXED_AGENT,
  CRYPTO_ACCOUNTANT_EXAMPLE_PHRASES,
} from './agents/crypto-accountant.js';
export {
  CRYPTO_ACCOUNTANT_PROFILES,
  BLOCKCHAIN_SANDBOX_BROWSER_PROFILE,
  SESSION_HOME_READONLY_TERMINAL_PROFILE,
  BROWSER_ONLY_DESKTOP_APP_PROFILE,
} from './profiles/crypto-accountant-profiles.js';
export {
  ROOT_AGENT,
  ROOT_AGENT_ID,
  ROOT_AGENT_SCENARIOS,
  ALL_ROOT_AGENT_EXAMPLE_PHRASES,
  ROOT_AGENT_EXAMPLE_PHRASES,
  ROOT_AGENT_FILLER_PHRASES,
  ROOT_AGENT_QUEUED_MESSAGE_PHRASES,
  ROOT_AGENT_INTRODUCTION_PHRASES,
  ROOT_AGENT_TOOLS,
  COMBINED_SYSTEM_PROMPT,
  BASE_SYSTEM_PROMPT,
  OSWORLD_BENCHMARK_PROMPTS,
  OSWORLD_STATS,
} from './agents/root-agent.js';
export {
  MYRA_PERSONALIZATION_AGENT,
  MYRA_PERSONALIZATION_AGENT_ID,
  MYRA_LINKED_GLOBAL_SKILL_IDS,
  MYRA_PERSONALIZATION_PROFILES,
} from './agents/myra-personalization.js';
export { GIZMO_AGENT, GIZMO_AGENT_ID } from './agents/gizmo.js';
export {
  DEFAULT_WORKSPACE_TASKS,
  MYRA_PERSONALIZATION_REFRESH_TASK_ID,
  MYRA_DAILY_GLINT_TASK_ID,
  MYRA_PERSONALIZATION_REFRESH_SYSTEM_TASK_KEY,
  MYRA_DAILY_GLINT_SYSTEM_TASK_KEY,
  MYRA_PERSONALIZATION_REFRESH_CATEGORY,
  MYRA_DAILY_GLINT_CATEGORY,
  MYRA_PERSONALIZATION_REFRESH_TASK_NAME,
  MYRA_PERSONALIZATION_REFRESH_TASK_DESCRIPTION,
  MYRA_DAILY_GLINT_TASK_NAME,
  MYRA_DAILY_GLINT_TASK_DESCRIPTION,
  MYRA_PERSONALIZATION_REFRESH_TASK_MESSAGE,
} from './tasks/index.js';
export { DEFAULT_WORKSPACE_PACKAGE } from './manifest.js';

// Re-export the agent archive builder and utilities
export {
  buildAgentArchive,
  buildSingleAgentArchive,
  buildDefaultsArchive,
  serializeRecord,
  generateArchiveFilename,
  updateArchiveMetadata,
  extractPublishableInfo,
  type AgentArchive,
  type AgentArchiveMetadata,
  type AgentArchiveInput,
  type DefaultsArchiveInput,
} from './archive-builder.js';

// Export list of all default workspace agents
import type { AgentConfig, AgentScenario } from '@aglit-ai/types';
import {
  CRYPTO_ACCOUNTANT_AGENT,
  CRYPTO_ACCOUNTANT_UNSANDBOXED_AGENT,
} from './agents/crypto-accountant.js';
import { CRYPTO_ACCOUNTANT_PROFILES } from './profiles/crypto-accountant-profiles.js';
import { CRYPTO_ACCOUNTANT_CUSTOM_TOOLS } from './tools/crypto-accountant-tools.js';
import { MYRA_CUSTOM_TOOLS } from './tools/myra-tools.js';
import {
  ROOT_PUBLISHED_AGENT,
  ROOT_PUBLISHED_SCENARIOS,
  ROOT_PUBLISHED_AGENT_ID,
  ROOT_AGENT_PROFILES,
} from './agents/root-agent.js';
import {
  MYRA_PERSONALIZATION_AGENT,
  MYRA_PERSONALIZATION_AGENT_ID,
  MYRA_PERSONALIZATION_PROFILES,
} from './agents/myra-personalization.js';
import { GIZMO_AGENT, GIZMO_AGENT_ID } from './agents/gizmo.js';
import { ROOT_AGENT_CUSTOM_TOOLS } from './tools/root-agent-tools.js';

// Re-export custom tools
export {
  CRYPTO_ACCOUNTANT_CUSTOM_TOOLS,
  GET_SATOSHI_TRANSACTIONS_TOOL,
} from './tools/crypto-accountant-tools.js';
export { MYRA_CUSTOM_TOOLS, MYRA_RANDOM_ART_STYLE_TOOL } from './tools/myra-tools.js';
export type { CustomToolRecord } from './tools/crypto-accountant-tools.js';

type ProfileSecuritySettings = {
  allowedOrigins?: string[];
  allowedCommands?: string[];
  allowedReadDirectories?: string[];
  allowedWriteDirectories?: string[];
  allowedAppIds?: string[];
};

type ProfileDefinition = {
  id: string;
  name?: string;
  description?: string;
  settings?: {
    securitySettings?: ProfileSecuritySettings;
  };
};

type ProfileSet = {
  browserProfile: ProfileDefinition;
  terminalProfile: ProfileDefinition;
  desktopAppProfile: ProfileDefinition;
};

export interface DefaultWorkspaceAgent {
  agent: AgentConfig;
  profiles: ProfileSet;
  customTools?: unknown[];
  scenarios?: AgentScenario[];
}

export const DEFAULT_WORKSPACE_AGENTS: Record<string, DefaultWorkspaceAgent> = {
  'crypto-accountant-agent': {
    agent: CRYPTO_ACCOUNTANT_AGENT,
    profiles: CRYPTO_ACCOUNTANT_PROFILES,
    customTools: CRYPTO_ACCOUNTANT_CUSTOM_TOOLS,
  },
  'crypto-accountant-agent-unsandboxed': {
    agent: CRYPTO_ACCOUNTANT_UNSANDBOXED_AGENT,
    profiles: CRYPTO_ACCOUNTANT_PROFILES,
    customTools: CRYPTO_ACCOUNTANT_CUSTOM_TOOLS,
  },
  [ROOT_PUBLISHED_AGENT_ID]: {
    agent: ROOT_PUBLISHED_AGENT,
    profiles: ROOT_AGENT_PROFILES,
    customTools: ROOT_AGENT_CUSTOM_TOOLS,
    scenarios: ROOT_PUBLISHED_SCENARIOS,
  },
  [MYRA_PERSONALIZATION_AGENT_ID]: {
    agent: MYRA_PERSONALIZATION_AGENT,
    profiles: MYRA_PERSONALIZATION_PROFILES,
    customTools: MYRA_CUSTOM_TOOLS,
  },
  [GIZMO_AGENT_ID]: {
    agent: GIZMO_AGENT,
    profiles: ROOT_AGENT_PROFILES,
  },
};
