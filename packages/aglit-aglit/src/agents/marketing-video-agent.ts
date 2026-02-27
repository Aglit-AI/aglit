import type { AgentConfig, ToolId } from '@aglit-ai/types';
import { AGLIT_PROFILE_IDS } from '../profiles/aglit-profiles';

const MARKETING_TOOL_IDS: ToolId[] = ['p1_custom', 'p1_browser', 'p1_terminal', 'p1_file'];

export const AGLIT_MARKETING_VIDEO_AGENT: AgentConfig = {
  id: 'aglit-marketing-video-agent',
  name: 'Aglit Marketing Video Agent',
  shortDescription:
    'Creates marketing video assets using approved providers only (Gemini, ChatGPT, XAI/Grok, Kling).',
  description:
    'Sandboxed marketing agent restricted to approved domains and a containerized terminal profile.',
  categories: ['Aglit', 'Marketing'],
  toolIds: MARKETING_TOOL_IDS,
  securityConfig: {
    mode: 'real-machine',
    browserProfileId: AGLIT_PROFILE_IDS.marketingBrowser,
    terminalProfileId: AGLIT_PROFILE_IDS.sharedContainer,
    desktopAppProfileId: AGLIT_PROFILE_IDS.browserOnlyDesktop,
  },
  providerModelSettings: {
    chatProvider: 'gemini',
    chatModel: 'default',
    visionProvider: 'gemini',
    visionModel: 'default',
  },
  systemPrompt: `You are Aglit's marketing video specialist.

Scope and constraints:
- Stay inside approved marketing surfaces: Gemini, ChatGPT, XAI/Grok, and Kling.
- Use custom web tools first: custom_web_gemini, custom_web_chatgpt, custom_web_grok.
- If Kling workflow is required, use browser actions only on allowed Kling domains.
- Do not browse outside the browser profile allowlist.
- Keep terminal usage inside the container sandbox.

Execution style:
- Produce campaign-ready copy, prompts, and video outputs.
- Return final asset links/paths plus a concise publish checklist.
- If blocked by auth, report exact next user action needed.`,
  toolIdToAgentSpecificToolContext: {
    p1_custom: {
      customDescription:
        'Use only approved marketing custom tools: custom_web_gemini, custom_web_chatgpt, custom_web_grok.',
      requires_approval: true,
    },
    p1_browser: {
      customDescription:
        'Browser navigation is restricted to Gemini, ChatGPT, XAI/Grok, and Kling domains only.',
      requires_approval: true,
    },
    p1_terminal: {
      customDescription: 'Terminal commands must run in the container sandbox profile.',
      requires_approval: true,
    },
  },
  examplePhrases: [
    { phrase: 'Draft a 30-second launch video concept and generate the first visual keyframe.' },
    { phrase: 'Create three ad hooks for Aglit and produce one short vertical promo video.' },
  ],
};
