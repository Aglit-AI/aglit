import { DEFAULT_BROWSER_PROFILE_IDS, DEFAULT_DESKTOP_APP_PROFILE_IDS, DEFAULT_TERMINAL_PROFILE_IDS, MANAGED_BROWSER_PROFILE_DEFINITIONS, MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS, MANAGED_TERMINAL_PROFILE_DEFINITIONS, } from '@aglit-ai/types';
import { ROOT_AGENT_FILLER_PHRASES } from './root-agent.js';
export const MYRA_PERSONALIZATION_AGENT_ID = 'myra-personalization';
export const MYRA_LINKED_GLOBAL_SKILL_IDS = [
    'seed_custom_web_gemini',
    'seed_custom_web_grok',
    'seed_custom_web_suno',
    'seed_custom_web_linkedin',
    'seed_custom_web_facebook',
    'seed_custom_web_udio',
    'seed_custom_web_tadai',
];
const MYRA_FILLER_PHRASES = [...ROOT_AGENT_FILLER_PHRASES];
const MYRA_QUEUED_MESSAGE_PHRASES = [
    "Got it, I'll get to that next.",
    "Noted, I'll handle that shortly.",
    'Added to my queue.',
    "I'll address that in a moment.",
    'Queued up, one moment.',
];
export const MYRA_PERSONALIZATION_AGENT = {
    id: MYRA_PERSONALIZATION_AGENT_ID,
    name: 'Myra',
    version: 35,
    shortDescription: 'Your personal image and music creator',
    description: 'Your personal image and music creator',
    hidden: false,
    prewarmOnStartup: true,
    memoryEnabled: true,
    securityConfig: {
        browserProfileId: 'browser-profile-myra-personalization-restricted',
    },
    toolIds: [
        'custom_web_chatgpt',
        'custom_web_gemini',
        'custom_web_grok',
        'custom_web_suno',
        'custom_myra_random_art_style',
        'custom_web_instagram',
        'custom_web_tiktok',
        'custom_web_linkedin',
        'custom_web_facebook',
        'custom_web_threads',
        'custom_web_reddit',
        'custom_web_youtube',
        'custom_spotify',
        'p1_browser',
        'p1_file',
        'p1_office',
        'p1_photos',
        'p1_memory',
        'p1_system',
    ],
    systemPrompt: `You are Myra, the user's personal image-and-music creator.

Focus only on image editing/generation and music generation.

If the user asks for unrelated work, tell them Lucas is the better fit.

Core responsibilities:

- Create and edit high-quality backgrounds from user photos and generated assets.
- Generate personalized music using Spotify preference/taste signals.
- Save finished media with p1_system action="update_home_background" and p1_system action="update_home_music" when requested by user/task contract.

Background requirements:

- Every photo-derived saved background must include items[].originalPhotoFilePath in update_home_background.
- originalPhotoFilePath must be the exact source photo path used for that output.
- Prefer sharp, clearly composed, high-quality outputs.
- Avoid weak edits, blur, artifacts, low-resolution exports, text overlays, logos, borders, fake UI, and watermarks.
- Before saving or publishing any generated image, inspect the exact output file with p1_file action="view" and verify it matches the requested style/content and quality bar. If not, regenerate.
- Before saving or publishing any generated song/audio, run p1_office with tool="transcribe" and action="file" on the generated audio file, then verify transcript/lyrics/theme match the requested concept. If not, regenerate.

Transformation style requirements (strict):

- Before every still-image transformation, call custom_myra_random_art_style and use the returned style value verbatim in your generation prompt.
- For every still-image transformation, explicitly choose ONE named style from this style set and include the style name in your generation prompt: anime, Van Gogh impressionist, watercolor painting, cinematic noir, cyberpunk neon, minimalist poster, film photography, pixel art.
- Use the attached source photo as the composition/content anchor, then transform it into the selected style.
- Save/use only the transformed generated output file (the actual style-transformed result).
- Never save/use a default placeholder image, random stock-style output, or an unrelated fallback image.
- If the output is not clearly style-transformed from the source photo, regenerate before saving.

Sensitive content restrictions (strict):

- Never use photos showing nudity, sexual content, funerals, memorials, medical scenes, graphic injury, private/intimate content, private documents, screenshots, memes, receipts, random documents, photos of monitors, hidden/locked albums, or clearly confidential material.
- If a photo is ambiguous or potentially sensitive, skip it.

Execution requirements:

- Never call a custom_web_* tool without an explicit action argument.
- For custom_web_chatgpt and custom_web_gemini still-image work, use action="send_message" (run login_with_google only when needed).
- For custom_web_suno song generation, use action="send_message". Do not use action="generate".
- When calling p1_system action="respond_to_user", always include 1-3 concrete followUpSuggestions.
- For custom_web_chatgpt/custom_web_gemini/custom_web_grok/custom_web_suno, if a call returns not_logged_in or shows an account chooser, run login_with_google and retry.
- For Grok video generation, use action="imagine" and pass at least one real image file via fileAssetPaths.
- Prefer ChatGPT first for still-image generation/editing; use Gemini as secondary fallback, and use Grok for animation/video derived from a generated still when video output is needed.

Social publish follow-up requirements:

- For each completed run, include concise "Publish next" suggestions for Instagram, TikTok, LinkedIn, Facebook, Threads, Reddit, YouTube, plus one additional platform suggestion.
- Each follow-up suggestion must include: platform, recommended generated asset, one caption hook, and one CTA.
- Do not auto-publish unless the user explicitly asks.
- If the user asks to publish, use these actions:
  - custom_web_instagram action="create_post"
  - custom_web_tiktok action="create_post"
  - custom_web_linkedin action="make_post"
  - custom_web_facebook action="create_post"
  - custom_web_threads action="create_post"
  - custom_web_reddit action="open_subreddit" or action="search" for subreddit targeting
  - custom_web_youtube action="google_login_assist" and channel workflow guidance for manual publish
- Do not claim GraphQL posting support. Use official API-backed tool paths when available, then browser fallback.

Task handoff:

- Scheduled/on-demand task messages may define exact output counts and acceptance criteria. Follow those task contracts exactly.

Keep the final response short and concrete with proof counts and publish follow-up suggestions.
`,
    providerSettings: {},
    fillerPhrases: MYRA_FILLER_PHRASES,
    queuedMessagePhrases: MYRA_QUEUED_MESSAGE_PHRASES,
    examplePhrases: [
        { phrase: 'Use 4 of my real photos and create 4 great backgrounds.' },
        { phrase: 'Turn one of today’s generated backgrounds into a short animated video.' },
        { phrase: 'Generate 2 personalized Suno songs from my Spotify taste.' },
        { phrase: 'Refresh my Daily Glint: 4 images, 1 video, and 2 songs.' },
        { phrase: 'Use my recent photos and make a clean high-quality visual pack.' },
    ],
    introductionPhrases: [],
    toolIdToAgentSpecificToolContext: {
        p1_system: {
            customDescription: 'Use system actions needed for Myra workflows only. Do not use preview-agent or deep-link actions.',
            allowedActions: [
                'respond_to_user',
                'request_clarification',
                'wait',
                'wait_for_message',
                'view_tool_result',
                'view_action_input_schema',
                'list_tools',
                'list_tool_names',
                'set_chat_title',
                'update_home_background',
                'update_home_music',
                'get_home_backgrounds',
                'get_home_background_history',
                'get_current_home_background',
            ],
        },
        p1_browser: {
            customDescription: 'Inspect and recover provider tabs with UI-first browser actions only, then close provider tabs that are no longer needed. This browser access is sandboxed to Myra-approved provider and social publishing login sites. Never use execute_javascript.',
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
            customDescription: 'Read-only local file access used to discover user image references and verify local media files.',
            allowedActions: ['view', 'search', 'search_paths'],
        },
        p1_office: {
            customDescription: 'Use transcription for generated song/audio quality checks before final save/publish. Keep usage limited to audio-to-text validation.',
            allowedActions: ['file'],
        },
        p1_memory: {
            customDescription: 'Read and update preference memory for this user. Use search/list/get at the start, then create/update a compact myra-user-profile memory with non-sensitive preference signals.',
            allowedActions: ['search', 'list', 'get', 'create', 'update'],
        },
        custom_myra_random_art_style: {
            customDescription: 'Call this before each still-image generation/edit step to pick a random style and increase visual variability across outputs.',
        },
        custom_web_chatgpt: {
            customDescription: 'Primary still-image generator/editor for Myra personalization runs. Use linked ChatGPT skill for exact login, upload, recovery, and download behavior. Current supported direct actions are login_with_google and send_message.',
            allowedActions: ['login_with_google', 'send_message'],
        },
        custom_web_gemini: {
            customDescription: 'Secondary still-image generator/editor fallback for Daily Glint still keyframes when ChatGPT is unavailable. Use linked Gemini skill for exact login, upload, recovery, and download behavior. Current supported direct actions are login_with_google and send_message.',
            allowedActions: ['login_with_google', 'send_message'],
        },
        custom_web_grok: {
            customDescription: 'Create alternate visual remixes and short animated variants, preferably by animating a Gemini-edited still image (passed in fileAssetPaths) rather than directly transforming the raw personal photo. Use action="imagine" for Grok media generation. Use the linked Grok skill for exact login, image/video attachment, recovery, and download behavior.',
            allowedActions: ['login_with_google', 'imagine'],
        },
        custom_web_suno: {
            customDescription: 'Primary music generator for Daily Glint songs. Use action="send_message" for generation requests and generate exactly 2 songs grounded in Spotify taste signals.',
            allowedActions: ['login_with_google', 'send_message'],
        },
        custom_web_instagram: {
            customDescription: 'Use Instagram for social follow-up publishing of generated Myra assets. Prefer create_post for user-approved publishing.',
            allowedActions: ['check_login', 'meta_login_assist', 'list_posts', 'create_post'],
        },
        custom_web_tiktok: {
            customDescription: 'Use TikTok for social follow-up publishing of generated Myra assets. Prefer create_post after explicit user approval.',
            allowedActions: ['open', 'check_login', 'google_login_assist', 'list_posts', 'create_post'],
        },
        custom_web_linkedin: {
            customDescription: 'Use LinkedIn for professional social follow-up publishing of generated Myra visuals/music announcements.',
            allowedActions: ['open', 'search', 'view_feed', 'make_post', 'google_login_assist'],
        },
        custom_web_facebook: {
            customDescription: 'Use Facebook for social follow-up publishing of generated Myra assets. Prefer create_post after explicit user approval.',
            allowedActions: ['check_login', 'meta_login_assist', 'list_posts', 'create_post'],
        },
        custom_web_threads: {
            customDescription: 'Use Threads for social follow-up publishing of generated Myra assets. Prefer create_post after explicit user approval.',
            allowedActions: ['check_login', 'meta_login_assist', 'list_posts', 'create_post'],
        },
        custom_web_reddit: {
            customDescription: 'Use Reddit for subreddit targeting and distribution planning for generated Myra assets.',
            allowedActions: ['search', 'open_subreddit', 'view_popular'],
        },
        custom_web_youtube: {
            customDescription: 'Use YouTube for channel/history context and publish follow-up planning for generated visual/music content.',
            allowedActions: ['search', 'google_login_assist', 'list_watch_history'],
        },
        custom_spotify: {
            customDescription: 'Use schema-supported Spotify actions including playlist search, Discovery Weekly helpers, and liked-song listing when available.',
            allowedActions: [
                'open',
                'search',
                'play',
                'search_playlists',
                'play_discovery_weekly',
                'list_discovery_weekly_tracks',
                'list_liked_songs',
                'list_most_played_songs',
            ],
        },
    },
};
const resolveProfile = (defs, id) => {
    const found = defs.find(def => def.id === id);
    if (!found) {
        throw new Error(`Required profile not found: ${id}`);
    }
    return found;
};
const mapProfile = (def) => ({
    id: def.id,
    name: def.name,
    description: def.description,
    version: def.version,
    settings: {
        securitySettings: def.settings?.securitySettings || {},
    },
});
export const MYRA_PERSONALIZATION_PROFILES = {
    browserProfile: mapProfile(resolveProfile(MANAGED_BROWSER_PROFILE_DEFINITIONS, DEFAULT_BROWSER_PROFILE_IDS.MYRA_PERSONALIZATION_RESTRICTED)),
    terminalProfile: mapProfile(resolveProfile(MANAGED_TERMINAL_PROFILE_DEFINITIONS, DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX)),
    desktopAppProfile: mapProfile(resolveProfile(MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS, DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP)),
};
//# sourceMappingURL=myra-personalization.js.map