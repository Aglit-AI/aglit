import type { CustomToolRecord } from './crypto-accountant-tools.js';

export const CUSTOM_SCENARIO_BLOCKCHAIN_WALKTHROUGH_TOOL: CustomToolRecord = {
  id: 'custom_scenario_blockchain_walkthrough',
  tool: {
    id: 'custom_scenario_blockchain_walkthrough',
    name: 'custom_scenario_blockchain_walkthrough',
    normalizedName: 'custom_scenario_blockchain_walkthrough',
    description:
      'Narrated blockchain walkthrough that opens an explorer, stages trimmed data into a Google Sheet, and calls out the removed transaction.',
    categories: ['Demo', 'crypto'],
    inputSchema: {
      type: 'object',
      properties: {
        address: { type: 'string', description: 'Wallet address to inspect' },
        explorerUrl: { type: 'string', description: 'Explorer URL to open' },
        introPhrase: { type: 'string', description: 'Spoken intro phrase for the scenario' },
        sheetUrl: { type: 'string', description: 'Google Sheet URL to stage data in' },
      },
    },
    outputSchema: { type: 'object' },
    type: 'script',
  },
  testCases: [],
  createdAt: '2025-02-12T00:00:00.000Z',
  updatedAt: '2025-02-12T00:00:00.000Z',
  version: 0,
  isLatest: true,
  storage: {
    sessionId: 'published-agents',
    toolPath: 'published-agents/custom_scenario_blockchain_walkthrough',
  },
};

export const CUSTOM_SCENARIO_LUCAS_INTRO_SHOWCASE_TOOL: CustomToolRecord = {
  id: 'custom_scenario_lucas_intro_showcase',
  tool: {
    id: 'custom_scenario_lucas_intro_showcase',
    name: 'custom_scenario_lucas_intro_showcase',
    normalizedName: 'custom_scenario_lucas_intro_showcase',
    description:
      'Lucas spotlights terminal, browser, and native app control: runs hello world in a terminal, pulls Yahoo headlines, and fills a Numbers sheet with a checkerboard plus a pawn move.',
    categories: ['Demo', 'intro'],
    inputSchema: {
      type: 'object',
      properties: {
        newsUrl: {
          type: 'string',
          description: 'Override the news site to browse (default Yahoo News)',
        },
        checkerboardSize: {
          type: 'number',
          description: 'Checkerboard dimension (N x N). Defaults to 8 and clamps between 4 and 20.',
        },
        introLine: {
          type: 'string',
          description: 'Intro line for the avatar to speak before running the demo',
        },
      },
    },
    outputSchema: { type: 'object' },
    type: 'script',
  },
  testCases: [],
  createdAt: '2025-02-20T00:00:00.000Z',
  updatedAt: '2025-02-20T00:00:00.000Z',
  version: 0,
  isLatest: true,
  storage: {
    sessionId: 'published-agents',
    toolPath: 'published-agents/custom_scenario_lucas_intro_showcase',
  },
};

export const CUSTOM_SCENARIO_LUCAS_PR_TAKEOVER_TOOL: CustomToolRecord = {
  id: 'custom_scenario_lucas_pr_takeover',
  tool: {
    id: 'custom_scenario_lucas_pr_takeover',
    name: 'custom_scenario_lucas_pr_takeover',
    normalizedName: 'custom_scenario_lucas_pr_takeover',
    description:
      'Lucas marketing skit where he takes over a PR, breaks apart a giant file, adds tests, and records the full flow with voice overlay.',
    categories: ['Demo', 'marketing'],
    inputSchema: {
      type: 'object',
      properties: {
        introCritique: {
          type: 'string',
          description: 'Opening critique line Lucas should deliver',
        },
        userCutoffLine: {
          type: 'string',
          description: 'Line representing the user interruption',
        },
        takeoverLine: {
          type: 'string',
          description: 'Line Lucas speaks while taking over the task',
        },
        codexLine: {
          type: 'string',
          description: 'Line about using Codex for large refactors',
        },
        demoRoot: {
          type: 'string',
          description: 'Filesystem path for the temporary PR demo workspace',
        },
        recordDisplay: {
          type: 'number',
          description: 'Display index to record (1 = primary)',
        },
        overlayMode: {
          type: 'string',
          description: "Overlay mode: 'text' (scripted/no hot mic) or 'voice' (interactive)",
        },
        enableVoiceLoop: {
          type: 'string',
          description: "Set to 'true' to keep voice loop active during scenario (default false)",
        },
        speakWithPlayback: {
          type: 'string',
          description: "Set to 'false' to skip explicit audio playback after avatar speech",
        },
        captureSpeakerAudio: {
          type: 'string',
          description: "Set to 'true' to record system/speaker audio in the exported video",
        },
        captureMicrophoneAudio: {
          type: 'string',
          description: "Set to 'true' to include microphone capture in the exported video",
        },
        timelineSpeed: {
          type: 'number',
          description: 'Timeline playback speed multiplier (1 = normal, 0.5 = slower, 2 = faster)',
        },
        timelineOffsetMs: {
          type: 'number',
          description:
            'Shift all timeline cue timestamps by this many milliseconds (positive delays, negative starts earlier)',
        },
        timelineLogDir: {
          type: 'string',
          description: 'Directory where timeline execution logs are written (defaults to /tmp)',
        },
      },
    },
    outputSchema: { type: 'object' },
    type: 'script',
  },
  testCases: [],
  createdAt: '2026-02-12T00:00:00.000Z',
  updatedAt: '2026-02-12T00:00:00.000Z',
  version: 0,
  isLatest: true,
  storage: {
    sessionId: 'published-agents',
    toolPath: 'published-agents/custom_scenario_lucas_pr_takeover',
  },
};

export const ROOT_AGENT_CUSTOM_TOOLS: CustomToolRecord[] = [
  CUSTOM_SCENARIO_BLOCKCHAIN_WALKTHROUGH_TOOL,
  CUSTOM_SCENARIO_LUCAS_INTRO_SHOWCASE_TOOL,
  CUSTOM_SCENARIO_LUCAS_PR_TAKEOVER_TOOL,
];
