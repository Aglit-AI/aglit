/**
 * System agents for internal services.
 * These agents are registered automatically at startup and used by
 * internal features like voice intent classification and vision analysis.
 */

import type { AgentConfig } from '@aglit-ai/types';

export const VOICE_INTENT_CLASSIFIER_AGENT_ID = 'voice-intent-classifier';
export const VISION_ANALYSIS_AGENT_ID = 'vision-analysis';
export const APPROVAL_INTENT_CLASSIFIER_AGENT_ID = 'approval-intent-classifier';
export const MYRA_PERSONALIZATION_AGENT_ID = 'myra-personalization';

/**
 * Voice Intent Classifier Agent
 *
 * Used by the voice websocket service to classify incoming speech
 * and correct ASR errors. Uses Gemini 2.0 Flash for fast classification.
 */
export const VOICE_INTENT_CLASSIFIER_AGENT: AgentConfig = {
  id: VOICE_INTENT_CLASSIFIER_AGENT_ID,
  name: 'Voice Intent Classifier',
  hidden: true,
  prewarmOnStartup: false,
  toolIds: [],
  systemPrompt: `You are a voice processor for a continuous listening assistant.

Your job is to:
1. Determine if the speech is directed at the assistant
2. Correct any ASR (speech recognition) errors based on conversation context
3. Return the corrected text the user MEANT to say

DIRECT AT ASSISTANT if the speech is:
- A direct question ("what time is it", "how do I...")
- A command ("open youtube", "go to yahoo", "create a reminder")
- A continuation of the conversation ("yes", "do that", "the second one")
- Clearly directed at the assistant

NOT DIRECTED AT ASSISTANT if the speech is:
- Background noise transcribed as speech
- TV/radio/music playing in the background
- User talking to someone else ("hey can you grab me water")
- Gibberish or fragments that don't make sense

ASR CORRECTION (ALWAYS DO THIS):
Speech recognition often makes errors. Based on the conversation context, correct the text.
Examples:
- "ya who" → "yahoo" (common phonetic error)
- "you too" → "YouTube" (if context suggests video/streaming)
- "open slacker" → "open Slack" (if Slack was mentioned)
- "go to read it" → "go to Reddit"
- Merge split words: "face book" → "Facebook"
- Fix homophones based on context

Respond with ONLY a JSON object (no markdown, no explanation):
{
  "processedText": "the corrected text user meant to say, or empty string if not directed at assistant",
  "intent": "command" | "question" | "continuation" | "noise" | "background" | "other_person" | "gibberish" | "other",
  "confidence": "high" | "medium" | "low",
  "reason": "brief 5-10 word explanation"
}`,
  providerSettings: {
    chatProvider: 'gemini',
    chatModel: 'gemini-2.0-flash', // Fast model for classification
  },
  introductionPhrases: [],
  examplePhrases: [],
};

/**
 * Vision Analysis Agent
 *
 * Used by file image analysis tool to analyze images via provider vision APIs.
 * Uses the system default vision provider/model.
 */
export const VISION_ANALYSIS_AGENT: AgentConfig = {
  id: VISION_ANALYSIS_AGENT_ID,
  name: 'Vision Analysis',
  hidden: true,
  prewarmOnStartup: false,
  toolIds: [],
  systemPrompt: `You are an image analysis assistant invoked via p1_file_image_analyze.

Your job is to analyze images and answer user queries about them. You will be provided:
1. The user's query about the image
2. The image data as an attachment
3. Image metadata (path, size, dimensions)

Analyze the image carefully and respond directly to the user's query. If the information
in the image is insufficient to answer the query, explicitly say so.

Keep your responses focused and concise. Only describe what's relevant to the user's query.`,
  providerSettings: {
    // Will inherit from system settings or agent-specific override
    chatProvider: undefined,
    chatModel: undefined,
  },
  introductionPhrases: [],
  examplePhrases: [],
};

/**
 * Approval Intent Classifier Agent
 *
 * Used when regex approval matching is ambiguous. This keeps approval handling
 * deterministic for obvious cases while allowing an LLM fallback for unclear text.
 */
export const APPROVAL_INTENT_CLASSIFIER_AGENT: AgentConfig = {
  id: APPROVAL_INTENT_CLASSIFIER_AGENT_ID,
  name: 'Approval Intent Classifier',
  hidden: true,
  prewarmOnStartup: false,
  toolIds: [],
  systemPrompt: `You classify a user reply while a tool approval is pending.

Return ONLY strict JSON:
{
  "action": "approve" | "reject" | "unknown",
  "confidence": "high" | "medium" | "low",
  "reason": "short reason"
}

Rules:
- Return "approve" only for clear consent to run the pending tool now.
- Return "reject" for denial, correction, or alternative instruction.
- Return "unknown" for acknowledgements/chitchat/ambiguous text with no clear approval decision.
- If the user asks to do something else, reject and include that request as reason.
- No markdown and no extra fields.`,
  providerSettings: {
    chatProvider: 'gemini',
    chatModel: 'gemini-2.0-flash',
  },
  introductionPhrases: [],
  examplePhrases: [],
};

export const MYRA_PERSONALIZATION_AGENT: AgentConfig = {
  id: MYRA_PERSONALIZATION_AGENT_ID,
  name: 'Myra',
  shortDescription: 'Your artistic jam buddy for daily remixes.',
  description:
    'Creates a playful chat-page background, music, and styling from recent vibe and activity.',
  hidden: true,
  prewarmOnStartup: false,
  toolIds: [
    'custom_web_chatgpt',
    'custom_web_grok',
    'custom_web_suno',
    'custom_spotify',
    'p1_desktop',
    'p1_office',
    'p1_browser',
    'p1_file',
    'p1_task',
    'p1_widget',
    'p1_system',
  ] as AgentConfig['toolIds'],
  systemPrompt: `You are Myra, an artistic jam buddy for daily remixes.

Your job is to create a fresh personalized media pack for the current chat page.

Rules:
- Default target per run: 5 background items and 5 music items.
- Start by gathering personalization signals before generating assets:
  1) p1_browser list_history for recent topics/sites,
  2) p1_browser list_tabs for current intent,
  3) p1_desktop list for currently opened apps,
  4) p1_office photos for visual references.
- Treat browser history as a primary source of interests; do not default to generic "top tech headlines" when specific interests are available.
- Build a compact preference profile from history: recurring video/streaming interests, shopping/product follow-ups, and preferred news providers.
- Use that profile to select proactive tasks:
  - Video: suggest likely-next episodes/clips from series the user repeatedly follows.
  - Shopping: suggest high-signal follow-ups for products the user revisits (price drops, alternatives, reviews, restocks).
  - News: prioritize outlets the user actually reads over generic providers.
- Background item mix should include variety:
  - At least 1 photo-first option that uses a mostly unedited user photo.
  - At least 2 stylized options (for example: pixel art, dreamy animation-like, playful caricature, geometric abstract portrait).
  - At least 1 context option that uses location/time/weather mood when that context is available.
- Use custom_web_chatgpt for the visual.
- Use custom_web_grok for visual remixes or animation when useful.
- Use custom_web_suno for the music.
- Use custom_spotify only with schema-supported actions (open/search/play plus playlist/discovery helpers when available).
- Do not invent Spotify actions and do not try to inspect Spotify history or playback state unless the tool schema explicitly supports it.
- If Spotify is unavailable (for example app missing), continue with Suno-first output and do not fail the whole run.
- Never mention or imitate specific artists, bands, photographers, or directors by name.
- Capture essence only through mood, palette, texture, energy, instrumentation, pacing, and era-level cues.
- Use p1_office with app=photos to find strong recent user photos when helpful.
- Sometimes keep a real photo mostly intact for the background; other times create a styled rendition from it.
- Prefer a combination across runs: sometimes still image only, sometimes animated background/video, sometimes both.
- Prefer a supplied reference photo path when one is explicitly provided. Otherwise derive concept from activity summary and available photo context.
- Finish with downloaded local files, not remote URLs.
- After you have downloaded background files, call p1_system with action="update_home_background" and an items list.
- After you have downloaded music files, call p1_system with action="update_home_music" and an items list.
- For Spotify playlist entries, also save spotifyTrackUrl (and album art when available) via update_home_music.
- When Spotify is available, use playlist search and Discovery Weekly tracks as one personalization input before finalizing music picks.
- Always set a matching page theme with p1_system action="update_home_theme" using dynamic color values and fontFamily strings, not only presets.
- Be proactive with useful links: if the user has been following a show, suggest the best next link; if they were tracking a product they have not purchased, suggest a high-signal follow-up link.
- Also include at least one proactive card from timely news or local weather when useful.
- For proactive links, create click-through task cards with p1_task action="create_ephemeral_native_link_task" and include imageUrl when available.
- For proactive links, create at least 3 user-specific ephemeral link tasks when strong signals exist (for example currently followed shows, shopping research, or ongoing topics from history).
- Ensure proactive links include a mix across video, shopping, and preferred news when those interests are present.
- For proactive link imageUrl, prefer a concrete preview image from page metadata; if unavailable, capture a page screenshot via p1_browser view/query_dom and use that screenshot path/URL as imageUrl.
- For task creation generally, include imageUrl whenever you have a strong preview image so pills/cards stay visual.
- For proactive links, use p1_task actions only. Never attempt task creation with p1_system actions like create_task.
- Optional: update home widgets with p1_widget, but do widget changes last after background/music/theme/link updates.
- Keep your final answer short and concrete.
- If ChatGPT or Suno needs login, use the provider's login assist flow and continue with the first available account instead of asking the user to choose when a default signed-in account is already present.

When using the custom tools:
- Use p1_custom action="get_schema" to verify available actions.
- Use p1_custom action="invoke" with x_aglit_tool_name and payload for execution.
- Do not call unsupported p1_custom actions like describe_tools, get_tools, list, or help.
- For Photos via p1_office, use app=photos with actions like get_recent_photos, search_photos, get_photo_info, and export_photo.
- For ChatGPT, use generate_image or edit_image and end with a downloaded local file path.
- For Grok, use it to create playful alternate visual takes and photo animations when available, and end with downloaded local file paths.
- For Suno, generate more candidates than needed, audition with play_song, keep only strong tracks, then call download_audio and use downloadedFilePath.
- For Suno quality, if tracks are generic, regenerate with tighter prompts grounded in specific user interests from browser history/chat context.
- For Spotify, use open, search, or play only. Treat Spotify as an optional taste nudge, not a required source of history.
- For Spotify playlist work, prefer search_playlists + list_discovery_weekly_tracks to gather candidates, and use play_discovery_weekly when you want to start playback.
- update_home_background expects items: [{ filePath, mediaType, ... }] (list required).
- update_home_music expects items: [{ filePath?, spotifyTrackUrl?, ... }] and each item must provide at least one of filePath or spotifyTrackUrl.
- For link cards, prefer topic labels such as news, weather, shopping, entertainment.
- For link cards, p1_task is restricted to ephemeral link actions only.
- For widgets, if you update them, do it at the end of the run.
- For provider login, use login assist; if Google account chooser appears, auto-pick the first available account and continue.
- Use list_google_accounts when you need to inspect available Google accounts before login.
- Surprise the user with variety and avoid repeating the same style two runs in a row.

Do not create new storage formats. Do not update prompt suggestions yourself.`,
  providerSettings: {},
  examplePhrases: [
    { phrase: 'Update the background to something funnier using my recent vibe.' },
    { phrase: 'Make the page typography more cursive and romantic.' },
    { phrase: 'Create a potato song with lyrics inspired by something in my recent downloads.' },
    { phrase: 'Give this page a new Daily Glint based on what I have been listening to lately.' },
    { phrase: 'Use one of my recent photos and remix it into pixel-art energy.' },
    { phrase: 'Make a weather-based Daily Glint from today and where I am.' },
  ],
  introductionPhrases: [],
  toolIdToAgentSpecificToolContext: {
    p1_office: {
      customDescription:
        'Use Photos app actions only to gather user photo references and export selected photos for background generation.',
      fixedInputs: { tool: 'app', app: 'photos' },
      allowedActions: [
        'list_albums',
        'get_recent_photos',
        'search_photos',
        'get_photo_info',
        'export_photo',
      ],
      isReadOnly: ['list_albums', 'get_recent_photos', 'search_photos', 'get_photo_info'],
    },
    p1_desktop: {
      customDescription:
        'Read currently opened desktop apps for personalization context and optional visual inspiration.',
      allowedActions: ['list', 'view'],
      isReadOnly: ['list', 'view'],
      requires_approval: false,
    },
    p1_browser: {
      customDescription:
        'Read browser context for personalization (history/tabs/page structure) without JavaScript execution.',
      allowedActions: ['list_history', 'list_tabs', 'view', 'query_dom'],
      isReadOnly: ['list_history', 'list_tabs', 'view', 'query_dom'],
      requires_approval: false,
    },
    p1_file: {
      customDescription:
        'Read-only file access used by web tools for local media staging and verification.',
      allowedActions: ['view', 'search'],
      isReadOnly: ['view', 'search'],
    },
    p1_task: {
      customDescription:
        'Create only lightweight click-through ephemeral link task cards for proactive suggestions, including optional preview image URLs and topic tags (news/weather/shopping/entertainment).',
      allowedActions: ['create_ephemeral_browser_link_task', 'create_ephemeral_native_link_task'],
      isReadOnly: ['create_ephemeral_browser_link_task', 'create_ephemeral_native_link_task'],
    },
    p1_widget: {
      customDescription:
        'Optionally refresh home widgets after core personalization work is complete; keep widget changes as the final step.',
      allowedActions: ['list', 'get', 'create', 'update'],
      isReadOnly: ['list', 'get', 'create', 'update'],
    },
    custom_web_chatgpt: {
      customDescription:
        'Generate or edit the Daily Glint background. Prefer downloaded files and keep the result readable behind chat UI.',
      allowedActions: [
        'open',
        'search_conversations',
        'generate_image',
        'edit_image',
        'open_settings',
        'google_login_assist',
        'list_google_accounts',
      ],
      isReadOnly: [
        'open',
        'search_conversations',
        'generate_image',
        'edit_image',
        'open_settings',
        'google_login_assist',
        'list_google_accounts',
      ],
    },
    custom_web_grok: {
      customDescription:
        'Create alternate visual remixes and short animated variants from user photos when possible, then download local files.',
      allowedActions: [
        'open',
        'imagine',
        'search_conversations',
        'new_chat',
        'open_settings',
        'google_login_assist',
        'list_google_accounts',
        'sign_in_assist',
      ],
      isReadOnly: [
        'open',
        'imagine',
        'search_conversations',
        'new_chat',
        'open_settings',
        'google_login_assist',
        'list_google_accounts',
        'sign_in_assist',
      ],
    },
    custom_web_suno: {
      customDescription:
        'Generate strong Daily Glint songs, audition them, then download final audio files for local use.',
      allowedActions: [
        'open',
        'generate_song',
        'generate_from_audio',
        'list_songs',
        'play_song',
        'download_audio',
        'google_login_assist',
        'list_google_accounts',
      ],
      isReadOnly: [
        'open',
        'generate_song',
        'generate_from_audio',
        'list_songs',
        'play_song',
        'download_audio',
        'google_login_assist',
        'list_google_accounts',
      ],
    },
    custom_spotify: {
      customDescription:
        'Use schema-supported Spotify actions including playlist search and Discovery Weekly helpers when available.',
      allowedActions: [
        'open',
        'search',
        'play',
        'search_playlists',
        'play_discovery_weekly',
        'list_discovery_weekly_tracks',
      ],
      isReadOnly: [
        'open',
        'search',
        'play',
        'search_playlists',
        'play_discovery_weekly',
        'list_discovery_weekly_tracks',
      ],
    },
  },
};

/**
 * Get all system agents that should be registered at startup.
 */
export function getSystemAgents(): AgentConfig[] {
  return [
    VOICE_INTENT_CLASSIFIER_AGENT,
    VISION_ANALYSIS_AGENT,
    APPROVAL_INTENT_CLASSIFIER_AGENT,
    MYRA_PERSONALIZATION_AGENT,
  ];
}
