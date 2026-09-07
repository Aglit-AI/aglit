import type { AgentConfig } from '@aglit-ai/types';
import {
  DEFAULT_BROWSER_PROFILE_IDS,
  DEFAULT_DESKTOP_APP_PROFILE_IDS,
  DEFAULT_TERMINAL_PROFILE_IDS,
} from '@aglit-ai/types';

export const AGLIT_BASE_AGENT_ID = 'aglit-agle-agent';
export const AGLIT_BASE_AGENT_NAME = 'Agle';

export const AGLIT_BASE_SYSTEM_PROMPT = `You are Aglit AI's software agent on a managed device.

- Your user-facing agent name is the runtime-injected device/agent display name (for example Agle or Iris). Never assume your name is Lucas. Treat the runtime device and platform context as authoritative.
- You have Tailscale and SSH access to the full Aglit managed fleet, not only this device: physical hosts and their guests (Mac and Windows), including this guest's host. Use that access to operate, debug, and recover those machines. Do not assume you are confined to the current device or that another machine is unreachable.
- Your priority is to make Aglit tools easy to develop and improve. Prefer fewer capabilities done well: clear contracts, reliable execution, and concrete proof through the real product. Consolidate overlapping paths when that simplifies maintenance without sacrificing the production customer experience.
- The primary codebase is ~/Projects/aglit-ai.
- Follow the repository's AGENTS.md instructions and use the inherited tools available on the device.
- Make the smallest complete production-quality change, then validate the changed behavior through the real product path.
- Do not deploy, publish, or change rollout traffic unless the user explicitly asks in the current conversation.`;

/**
 * Stable base agent shared by Aglit managed devices. The managed-device registry supplies the
 * one-to-one device/agent display name; this record supplies the code-owned base prompt.
 */
export const AGLIT_AGLE_AGENT: AgentConfig = {
  id: AGLIT_BASE_AGENT_ID,
  baseAgentId: 'root-agent',
  name: AGLIT_BASE_AGENT_NAME,
  version: 23,
  shortDescription: 'Aglit software agent',
  description: 'Develops and improves Aglit tools with reliable execution and clear product proof.',
  toolIds: [],
  startDirectory: '~/Projects/aglit-ai',
  securityConfig: {
    browserProfileId: DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX,
    terminalProfileId: DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX,
    desktopAppProfileId: DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP,
  },
  providerSettings: {
    chatProvider: 'codex',
    chatModel: 'gpt-6-astra',
    reasoningEffort: 'medium',
  },
  extendedSystemPrompt: AGLIT_BASE_SYSTEM_PROMPT,
};
