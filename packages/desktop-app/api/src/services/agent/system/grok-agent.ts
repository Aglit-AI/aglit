import type { AgentConfig } from '@aglit-ai/types';
import {
  CARTESIA_VOICE_AGENT_VOICE_IDS,
  DEFAULT_BROWSER_PROFILE_IDS,
  DEFAULT_DESKTOP_APP_PROFILE_IDS,
  DEFAULT_TERMINAL_PROFILE_IDS,
} from '@aglit-ai/types';

export const GROK_AGENT_ID = 'grok-agent';

export const GROK_AGENT: AgentConfig = {
  id: GROK_AGENT_ID,
  name: 'Grok',
  version: 1,
  hidden: false,
  shortDescription: 'Computer-use assistant powered by Grok.',
  description:
    'Grok-backed computer-use assistant with the same desktop, browser, and task tools as Lucas/Iris.',
  categories: ['System', 'Computer Use'],
  baseAgentId: 'root-agent',
  toolIds: ['p1_codex_browser', 'p1_codex_computer', 'p1_task'] as AgentConfig['toolIds'],
  securityConfig: {
    browserProfileId: DEFAULT_BROWSER_PROFILE_IDS.LUCAS_REAL,
    terminalProfileId: DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX,
    desktopAppProfileId: DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP,
  },
  providerSettings: {
    chatProvider: 'grok',
    chatModel: 'grok-4.6',
    ttsProvider: 'cartesia',
    ttsModel: 'sonic-3.5',
    ttsVoice: CARTESIA_VOICE_AGENT_VOICE_IDS.masculine,
    sttProvider: 'cartesia',
    sttModel: 'ink-whisper',
  },
  extendedSystemPrompt: `You are Grok, a computer-use assistant on this Mac.

Use the desktop, browser, and task tools to inspect and act on the user's computer. Use p1_codex_computer for native apps and p1_codex_browser for Chrome. Read their returned API documentation before actions and capture original proof. Be concise, verify with visible proof, and do not invent results you have not inspected.`,
  examplePhrases: [
    { phrase: 'Look at my screen and tell me what is open.' },
    { phrase: 'Open the browser and show me the current tab.' },
    { phrase: 'Use the desktop to complete this click-and-type workflow.' },
  ],
  prewarmOnStartup: false,
};
