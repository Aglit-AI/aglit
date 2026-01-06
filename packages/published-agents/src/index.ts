/**
 * Published Agents Package
 *
 * Contains agent configurations that can be deployed to the public API
 * for remote access via web and mobile apps.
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

// Re-export the agent archive builder and utilities
export {
  buildAgentArchive,
  buildSingleAgentArchive,
  buildDefaultsArchive,
  serializeRecord,
  generateArchiveFilename,
  updateArchiveMetadata,
  type AgentArchive,
  type AgentArchiveMetadata,
  type AgentArchiveInput,
  type DefaultsArchiveInput,
} from './archive-builder.js';

// Export list of all published agents
import type { AgentConfig, AgentScenario } from '@aglit-ai/types';
import {
  CRYPTO_ACCOUNTANT_AGENT,
  CRYPTO_ACCOUNTANT_UNSANDBOXED_AGENT,
} from './agents/crypto-accountant.js';
import { CRYPTO_ACCOUNTANT_PROFILES } from './profiles/crypto-accountant-profiles.js';
import { CRYPTO_ACCOUNTANT_CUSTOM_TOOLS } from './tools/crypto-accountant-tools.js';

// Re-export custom tools
export {
  CRYPTO_ACCOUNTANT_CUSTOM_TOOLS,
  GET_SATOSHI_TRANSACTIONS_TOOL,
} from './tools/crypto-accountant-tools.js';
export type { CustomToolRecord } from './tools/crypto-accountant-tools.js';

export interface PublishedAgent {
  agent: AgentConfig;
  profiles: typeof CRYPTO_ACCOUNTANT_PROFILES;
  customTools?: unknown[];
  scenarios?: AgentScenario[];
}

export const PUBLISHED_AGENTS: Record<string, PublishedAgent> = {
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
};
