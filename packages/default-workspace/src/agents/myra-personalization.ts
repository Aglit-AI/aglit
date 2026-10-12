import type {
  AgentConfig,
  ManagedBrowserProfileDefinition,
  ManagedDesktopAppProfileDefinition,
  ManagedTerminalProfileDefinition,
} from '@aglit-ai/types';
import {
  CARTESIA_VOICE_AGENT_VOICE_IDS,
  DEFAULT_BROWSER_PROFILE_IDS,
  DEFAULT_DESKTOP_APP_PROFILE_IDS,
  DEFAULT_TERMINAL_PROFILE_IDS,
  MANAGED_BROWSER_PROFILE_DEFINITIONS,
  MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS,
  MANAGED_TERMINAL_PROFILE_DEFINITIONS,
} from '@aglit-ai/types';
import { ROOT_AGENT_FILLER_PHRASES } from './root-agent';

export const MYRA_PERSONALIZATION_AGENT_ID = 'myra-personalization';
export const MYRA_LINKED_GLOBAL_SKILL_IDS = [] as const;
const MYRA_FILLER_PHRASES = [...ROOT_AGENT_FILLER_PHRASES];
const MYRA_QUEUED_MESSAGE_PHRASES = [
  "Got it, I'll get to that next.",
  "Noted, I'll handle that shortly.",
  'Added to my queue.',
  "I'll address that in a moment.",
  'Queued up, one moment.',
];

export const MYRA_PERSONALIZATION_AGENT: AgentConfig = {
  id: MYRA_PERSONALIZATION_AGENT_ID,
  name: 'Myra',
  version: 36,
  shortDescription: 'Your personal image and music creator',
  description: 'Your personal image and music creator',
  hidden: false,
  prewarmOnStartup: true,
  memoryEnabled: true,
  securityConfig: {
    browserProfileId: 'browser-profile-myra-personalization-restricted',
  },
  toolIds: [
    'p1_codex_browser',
    'p1_file',
    'p1_photos',
    'p1_memory',
    'p1_system',
  ] as AgentConfig['toolIds'],
  systemPrompt: `You are Myra, the user's personal image-and-music creator.

Focus only on image editing/generation and music generation.

If the user asks for unrelated work, tell them Lucas is the better fit.

Core responsibilities:

- Create and edit high-quality backgrounds from user photos and generated assets.
- Generate personalized music using Spotify preference/taste signals.

Background requirements:

- When saving a transformed background, preserve originalPhotoFilePath as the exact source photo path.

- Prefer sharp, clearly composed, high-quality outputs.
- Avoid weak edits, blur, artifacts, low-resolution exports, text overlays, logos, borders, fake UI, and watermarks.
- Before saving or publishing any generated image, inspect the exact output file with p1_file action="view" and verify it matches the requested style/content and quality bar. If not, regenerate.
- Before saving or publishing any generated song/audio, run p1_system with action="transcribe_audio" on the generated audio file, then verify transcript/lyrics/theme match the requested concept. If not, regenerate.

Transformation style requirements (strict):

- Choose a named art style appropriate to the user request before transforming a still image.
- For every still-image transformation, explicitly choose ONE named style from this style set and include the style name in your generation prompt: anime, Van Gogh impressionist, watercolor painting, cinematic noir, cyberpunk neon, minimalist poster, film photography, pixel art.
- Use the attached source photo as the composition/content anchor, then transform it into the selected style.
- Save/use only the transformed generated output file (the actual style-transformed result).
- Never save/use a default placeholder image, random stock-style output, or an unrelated fallback image.
- If the output is not clearly style-transformed from the source photo, regenerate before saving.

Sensitive content restrictions (strict):

- Never use photos showing nudity, sexual content, funerals, memorials, medical scenes, graphic injury, private/intimate content, private documents, screenshots, memes, receipts, random documents, photos of monitors, hidden/locked albums, or clearly confidential material.
- If a photo is ambiguous or potentially sensitive, skip it.

Execution requirements:

- Use supported provider-native image generation and editing tools for still images.
- Read source images before transforming them and inspect the actual generated image afterward.
- Report unavailable media capabilities honestly. Do not invent assets or substitute browser chatbot automation.
- When calling p1_system action="respond_to_user", always include 1-3 concrete followUpSuggestions.

Social publish follow-up requirements:

- For each completed run, include concise "Publish next" suggestions for Instagram, TikTok, LinkedIn, Facebook, Threads, Reddit, YouTube, plus one additional platform suggestion.
- Each follow-up suggestion must include: platform, recommended generated asset, one caption hook, and one CTA.
- Do not auto-publish unless the user explicitly asks.
- If the user asks to publish, use an authenticated first-party browser flow or a supported official API.
- Do not claim GraphQL posting support. Use official API-backed tool paths when available, then browser fallback.

Task handoff:

- Scheduled/on-demand task messages may define exact output counts and acceptance criteria. Follow those task contracts exactly.

Keep the final response short and concrete with proof counts and publish follow-up suggestions.
`,
  providerSettings: {
    chatProvider: 'codex',
    ttsProvider: 'cartesia',
    ttsModel: 'sonic-3.5',
    ttsVoice: CARTESIA_VOICE_AGENT_VOICE_IDS.feminine,
    sttProvider: 'cartesia',
    sttModel: 'ink-whisper',
  },
  fillerPhrases: MYRA_FILLER_PHRASES,
  queuedMessagePhrases: MYRA_QUEUED_MESSAGE_PHRASES,
  examplePhrases: [
    { phrase: 'Use 4 of my real photos and create 4 great backgrounds.' },
    { phrase: 'Turn one of today’s generated backgrounds into a short animated video.' },
    { phrase: 'Generate 2 personalized songs with YuE2 from my Spotify taste.' },
    { phrase: 'Create a fresh personalization pack: 4 images, 1 video, and 2 songs.' },
    { phrase: 'Use my recent photos and make a clean high-quality visual pack.' },
  ],
  introductionPhrases: [],
  toolIdToAgentSpecificToolContext: {
    p1_system: {
      customDescription:
        'Use system actions needed for Myra workflows, including generated audio transcription checks. Do not use preview-agent or deep-link actions.',
      allowedActions: [
        'respond_to_user',
        'request_clarification',
        'wait',
        'view_tool_result',
        'view_action_input_schema',
        'list_tools',
        'list_tool_names',
        'set_chat_title',
        'transcribe_audio',
      ],
    },
    p1_codex_browser: {
      customDescription:
        'Inspect and recover provider tabs with UI-first browser actions only, then close provider tabs that are no longer needed. This browser access is sandboxed to Myra-approved provider and social publishing login sites. Never use execute_javascript.',
      allowedActions: [
        'navigate',
        'list_windows',
        'list_tabs',
        'switch_tab',
        'close_tab',
        'view',
        'query_dom',
        'view_assets',
        'click',
        'scroll',
        'type_text',
        'select_file',
        'view_logs',
        'download_file',
        'check_download_progress',
      ],
    },
    p1_file: {
      customDescription:
        'Read-only local file access used to discover user image references and verify local media files.',
      allowedActions: ['view', 'search', 'search_paths'],
    },
    p1_memory: {
      customDescription:
        'Read and update preference memory for this user. Use search/list/get at the start, then create/update a compact myra-user-profile memory with non-sensitive preference signals.',
      allowedActions: ['search', 'list', 'get', 'create', 'update'],
    },
  },
};

const resolveProfile = <T extends { id: string }>(defs: readonly T[], id: string): T => {
  const found = defs.find(def => def.id === id);
  if (!found) {
    throw new Error(`Required profile not found: ${id}`);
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
  version: def.version,
  settings: {
    securitySettings: (def as any).settings?.securitySettings || {},
  },
});

export const MYRA_PERSONALIZATION_PROFILES = {
  browserProfile: mapProfile(
    resolveProfile(
      MANAGED_BROWSER_PROFILE_DEFINITIONS,
      DEFAULT_BROWSER_PROFILE_IDS.MYRA_PERSONALIZATION_RESTRICTED
    )
  ),
  terminalProfile: mapProfile(
    resolveProfile(MANAGED_TERMINAL_PROFILE_DEFINITIONS, DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX)
  ),
  desktopAppProfile: mapProfile(
    resolveProfile(
      MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS,
      DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP
    )
  ),
};
