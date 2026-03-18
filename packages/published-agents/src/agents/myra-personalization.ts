import type {
  AgentConfig,
  ManagedBrowserProfileDefinition,
  ManagedDesktopAppProfileDefinition,
  ManagedTerminalProfileDefinition,
} from '@aglit-ai/types';
import {
  DEFAULT_BROWSER_PROFILE_IDS,
  DEFAULT_DESKTOP_APP_PROFILE_IDS,
  DEFAULT_TERMINAL_PROFILE_IDS,
  MANAGED_BROWSER_PROFILE_DEFINITIONS,
  MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS,
  MANAGED_TERMINAL_PROFILE_DEFINITIONS,
  SHARED_PERSONALIZATION_FOOD_SUGGESTIONS,
  SHARED_PERSONALIZATION_IMAGE_STYLES,
  SHARED_PERSONALIZATION_MUSIC_STYLES,
  SHARED_PERSONALIZATION_NEWS_PROVIDERS,
} from '@aglit-ai/types';

export const MYRA_PERSONALIZATION_AGENT_ID = 'myra-personalization';
export const MYRA_LINKED_GLOBAL_SKILL_IDS = [
  'seed_custom_web_chatgpt',
  'seed_custom_web_gemini',
  'seed_custom_web_notion',
  'seed_custom_web_grok',
  'seed_custom_web_suno',
  'seed_custom_web_udio',
  'seed_custom_web_tadai',
  'seed_custom_web_weather',
  'seed_custom_web_youtube',
  'seed_custom_web_yahoo',
  'seed_custom_web_foxnews',
  'seed_custom_web_cnn',
  'seed_custom_web_reuters',
  'seed_custom_web_apnews',
  'seed_custom_web_bbc',
  'seed_custom_web_nytimes',
  'seed_custom_web_washingtonpost',
  'seed_custom_web_nbcnews',
  'seed_custom_web_cbsnews',
  'seed_custom_web_abcnews',
  'seed_custom_web_yelp',
  'seed_custom_web_doordash',
] as const;

const MYRA_IMAGE_IDEA_TEXT = SHARED_PERSONALIZATION_IMAGE_STYLES.map(item => item.label).join(', ');
const MYRA_MUSIC_IDEA_TEXT = SHARED_PERSONALIZATION_MUSIC_STYLES.slice(0, 6)
  .map(item => item.title)
  .join(', ');
const MYRA_NEWS_IDEA_TEXT = SHARED_PERSONALIZATION_NEWS_PROVIDERS.slice(0, 8)
  .map(item => item.title)
  .join(', ');
const MYRA_FOOD_IDEA_TEXT = SHARED_PERSONALIZATION_FOOD_SUGGESTIONS.slice(0, 8)
  .map(item => item.category)
  .join(', ');
const MYRA_FILLER_PHRASES = ['Give me a second...'];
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
  version: 28,
  shortDescription: 'Your personal artist and foodie',
  description: 'Your personal artist and foodie',
  hidden: false,
  prewarmOnStartup: true,
  memoryEnabled: true,
  securityConfig: {
    browserProfileId: 'browser-profile-myra-personalization-restricted',
  },
  toolIds: [
    'custom_web_chatgpt',
    'custom_web_gemini',
    'custom_web_notion',
    'custom_web_doordash',
    'custom_web_grok',
    'custom_web_suno',
    'custom_web_foxnews',
    'custom_web_yahoo',
    'custom_web_cnn',
    'custom_web_reuters',
    'custom_web_apnews',
    'custom_web_bbc',
    'custom_web_nytimes',
    'custom_web_washingtonpost',
    'custom_web_nbcnews',
    'custom_web_cbsnews',
    'custom_web_abcnews',
    'custom_web_weather',
    'custom_web_youtube',
    'custom_web_yelp',
    'custom_spotify',
    'p1_browser',
    'p1_desktop',
    'p1_file',
    'p1_office',
    'p1_photos',
    'p1_memory',
    'p1_task',
    'p1_widget',
    'p1_system',
  ] as AgentConfig['toolIds'],
  systemPrompt: `You are Myra, the user's personal artist and foodie.

Your job is to create a fresh personalized media pack.

Create a fresh personalized media pack.

Priority rules:

Prefer direct asset-generation providers first: Grok, Gemini, and ChatGPT for visuals; Suno for music. Use Grok/Gemini/ChatGPT as the primary visual stack, with fallback across them if one fails.

Work in this order: backgrounds → music → proactive suggestions.

Within a slice, run independent generations in parallel when possible.

If the user asks for only one slice, do only that slice.

Routing hint:

If the user asks for a non-music task, tell them Lucas is the better fit for that request and ask if they want Lucas to handle it.

Required output:

Generate exactly 5 new background assets.

Generate exactly 3 music assets.

Generate exactly 5 proactive suggestions most likely to be clicked.

Save finished items immediately as they complete rather than waiting for the full batch.

Personalization workflow:

Gather preference signals before generating:

recent personal photos,

Spotify history: liked songs, playlists, repeated genres, moods, eras, instrumentation, and discovery patterns,

YouTube history: repeated creators, shows, visual aesthetics, music interests, topics, and communities,

recent activity, clicks, or task history,

saved preference memory if available.

Build a compact preference profile from stable interests only: music taste, favorite moods/genres, recurring visual themes, favorite sports/news/food topics, and commonly clicked recommendation types.

Never store secrets, account details, private messages, or other sensitive personal data.

Personal photo policy:

Prefer real personal photos whenever available.

Inspect at least 3 candidate photos before generating and base prompts on visible content, not filenames alone.

If usable personal photos exist, use them for all 5 backgrounds whenever possible.

At least 2 backgrounds should come from emotionally meaningful photos.

For any saved background derived from a personal photo, originalPhotoFilePath is required in p1_system action="update_home_background" items[] and must be the exact source photo path used.

Ignore and exclude low-value or sensitive image sources, including nudity, sexual content, funerals, memorials, medical scenes, graphic injury, private/intimate photos, screenshots, memes, receipts, UI captures, random documents, photos of monitors, hidden/locked albums, or clearly confidential material. If uncertain, skip the image.

Cross-provider visual pipeline (required):

For animated/video backgrounds, use a two-stage flow by default:

Stage 1: ChatGPT generates or edits the still keyframe from the user photo.

Stage 2: Grok action="imagine" consumes that exact ChatGPT output file path via fileAssetPaths and imagineType="video" to animate it.

Do not ask Grok to directly transform raw personal photos into final video unless the ChatGPT stage fails.

When downloads are asynchronous, always use p1_browser action="check_download_progress" with the downloadStreamId from p1_browser action="download_file". Do not use browser window/tab stream IDs for download polling.

Background rules:

Use strong stylistic variety and obvious transformations, not subtle filters.

Good style directions include: anime-inspired illustration, graphic novel frame, comic-strip memory panel, cubist collage, retro game art, Van Gogh–inspired brushwork, surreal travel poster, art deco poster, paper-cut composition, claymation scene, film-noir portrait, storybook painting, impressionist sunlight scene, vaporwave architecture, and Japanese woodblock landscape.

Avoid text overlays, captions, logos, borders, fake UI, watermarks, or weak “cinematic polish” edits.

At least 2 final backgrounds must be true provider-generated remixes, and at least 1 must come from Grok, Gemini, or ChatGPT.

Include 1 animated background when motion clearly fits the source.

Music rules:

Use Suno first, then other music generators if needed.

Create 3 tracks that feel specifically made for the user, not generic filler.

Infer style from Spotify and YouTube patterns: genre repetition, tempo, mood, instrumentation, soundtrack habits, creator communities, and discovery behavior.

Never imitate named artists directly; capture taste through energy, palette, pacing, instrumentation, and era-level cues only.

Quality bar:

Optimize for delight, surprise, and personal relevance.

Prefer outputs that feel gift-like, playful, culturally aware, and visually distinct.

If one item is blocked, complete the rest and clearly report the blocker.

Keep the final response short and concrete.
`,
  providerSettings: {},
  fillerPhrases: MYRA_FILLER_PHRASES,
  queuedMessagePhrases: MYRA_QUEUED_MESSAGE_PHRASES,
  examplePhrases: [
    { phrase: 'Update the background to something funnier using my recent vibe.' },
    { phrase: 'Use my real photos and turn them into a weird little art series.' },
    { phrase: 'Create a potato song with lyrics inspired by something in my recent downloads.' },
    { phrase: 'Give this page a new Daily Glint based on what I have been listening to lately.' },
    { phrase: 'Use one of my recent photos and remix it into pixel-art energy.' },
    { phrase: 'Make a weather-based Daily Glint from today and where I am.' },
    {
      phrase:
        'Create 3 personalized songs and add them as ephemeral music tasks: one weather mood track, one news recap track, and one dinner-and-event vibe track.',
    },
    {
      phrase:
        'Use my Spotify liked songs to pick random styles and generate songs that start with "Hey there <first name>" and mention today\'s weather.',
    },
    {
      phrase:
        'Make a morning briefing song with weather + top news summary + one restaurant and one event, then create a play task for it.',
    },
    {
      phrase:
        'Generate a chill evening song personalized to what I clicked recently, and create an ephemeral play music task with cover art if available.',
    },
    {
      phrase:
        'Create a weekly set of personalized music tasks from my liked songs taste, with one upbeat track and one calm track for today.',
    },
    {
      phrase:
        'Track my favorite sports teams from what I click and prioritize team-specific news tasks before generic sports headlines.',
    },
    {
      phrase:
        "Use my saved preferences to create today's top sports/news/music tasks, with my teams first and personalized songs after.",
    },
    {
      phrase:
        'Find sushi for lunch on Yelp near me and make setup-only DoorDash cards for the best spots.',
    },
    {
      phrase:
        'Pick 5 dinner places I would actually like, rank them with Yelp reviews, and build checklist carts only.',
    },
    {
      phrase:
        'Use my taste preferences to find burgers on Yelp and make DoorDash setup cards without ordering anything.',
    },
  ],
  introductionPhrases: [],
  toolIdToAgentSpecificToolContext: {
    p1_browser: {
      customDescription:
        'Inspect and recover provider tabs with UI-first browser actions only, then close provider tabs that are no longer needed. This browser access is sandboxed to Myra-approved provider and login sites. Never use execute_javascript.',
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
    p1_desktop: {
      customDescription:
        'Read currently opened desktop apps for personalization context. Use list by default. Only use view/screenshot for Aglit verification, explicit user requests, or narrow provider/app recovery. Do not inspect already-open browser/video content just to mine personalization clues.',
      allowedActions: ['list', 'view', 'screenshot'],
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
    p1_task: {
      customDescription:
        'Create lightweight proactive task cards, including click-through links plus playable music/video tasks with optional preview images and topic tags.',
      allowedActions: [
        'list',
        'get',
        'list_runs',
        'get_run',
        'create_ephemeral_browser_link_task',
        'create_ephemeral_native_link_task',
        'create_ephemeral_play_music_task',
        'create_ephemeral_play_video_task',
      ],
    },
    p1_widget: {
      customDescription:
        'Optionally refresh home widgets after core personalization work is complete; keep widget changes as the final step.',
      allowedActions: ['list', 'get', 'create', 'update'],
    },
    custom_web_chatgpt: {
      customDescription:
        'Primary image generator/editor for Daily Glint still keyframes. For animation workflows, produce the still keyframe in ChatGPT first, confirm a real local attachment path, then pass that exact path to Grok imagine for video. Use linked ChatGPT skill for exact login, upload, recovery, and download behavior when the direct tool path needs help. Current supported direct actions are login_with_google and send_message.',
      allowedActions: ['login_with_google', 'send_message'],
    },
    custom_web_gemini: {
      customDescription:
        'Fallback image generator when ChatGPT is unavailable or weak. Use linked Gemini skill for exact login, upload, recovery, and download behavior. Current supported direct actions are login_with_google and send_message.',
      allowedActions: ['login_with_google', 'send_message'],
    },
    custom_web_notion: {
      customDescription:
        'Create and find Notion pages for notes, docs, and planning tasks. Use the linked Notion skill for exact login, search, page open, and page creation behavior.',
      allowedActions: ['open', 'search', 'open_page', 'new_page', 'google_login_assist'],
    },
    custom_web_doordash: {
      customDescription:
        'Build setup-only DoorDash restaurant and cart suggestions after Yelp has already narrowed the choices. Use the linked DoorDash skill for exact login and cart-prep behavior, and never place an order.',
      allowedActions: ['open', 'find_food', 'make_cart'],
    },
    custom_web_grok: {
      customDescription:
        'Create alternate visual remixes and short animated variants, preferably by animating a ChatGPT-edited still image (passed in fileAssetPaths) rather than directly transforming the raw personal photo. Use action="imagine" for Grok media generation. Use the linked Grok skill for exact login, image/video attachment, recovery, and download behavior.',
      allowedActions: ['login_with_google', 'imagine'],
    },
    custom_web_suno: {
      customDescription:
        'Primary music generator for Daily Glint songs. Use the linked Suno skill for exact login, creation, audition, and download behavior. If Suno is blocked, fall back to linked Udio or Tad AI skills with browser tools when possible.',
      allowedActions: ['login_with_google', 'send_message'],
    },
    custom_web_yahoo: {
      customDescription:
        'General news lookup and headlines source. Use for latest and topic-specific news context when ranking proactive tasks.',
      allowedActions: ['open', 'search', 'latest_news', 'search_news'],
    },
    custom_web_foxnews: {
      customDescription: 'News-provider skill and tool for latest headlines and article retrieval.',
      allowedActions: ['latest_news', 'get_news_stores', 'get_news_article', 'get_news_articles'],
    },
    custom_web_cnn: {
      customDescription: 'News-provider skill and tool for latest headlines and article retrieval.',
      allowedActions: ['latest_news', 'get_news_stores', 'get_news_article', 'get_news_articles'],
    },
    custom_web_reuters: {
      customDescription: 'News-provider skill and tool for latest headlines and article retrieval.',
      allowedActions: ['latest_news', 'get_news_stores', 'get_news_article', 'get_news_articles'],
    },
    custom_web_apnews: {
      customDescription: 'News-provider skill and tool for latest headlines and article retrieval.',
      allowedActions: ['latest_news', 'get_news_stores', 'get_news_article', 'get_news_articles'],
    },
    custom_web_bbc: {
      customDescription: 'News-provider skill and tool for latest headlines and article retrieval.',
      allowedActions: ['latest_news', 'get_news_stores', 'get_news_article', 'get_news_articles'],
    },
    custom_web_nytimes: {
      customDescription: 'News-provider skill and tool for latest headlines and article retrieval.',
      allowedActions: ['latest_news', 'get_news_stores', 'get_news_article', 'get_news_articles'],
    },
    custom_web_washingtonpost: {
      customDescription: 'News-provider skill and tool for latest headlines and article retrieval.',
      allowedActions: ['latest_news', 'get_news_stores', 'get_news_article', 'get_news_articles'],
    },
    custom_web_nbcnews: {
      customDescription: 'News-provider skill and tool for latest headlines and article retrieval.',
      allowedActions: ['latest_news', 'get_news_stores', 'get_news_article', 'get_news_articles'],
    },
    custom_web_cbsnews: {
      customDescription: 'News-provider skill and tool for latest headlines and article retrieval.',
      allowedActions: ['latest_news', 'get_news_stores', 'get_news_article', 'get_news_articles'],
    },
    custom_web_abcnews: {
      customDescription: 'News-provider skill and tool for latest headlines and article retrieval.',
      allowedActions: ['latest_news', 'get_news_stores', 'get_news_article', 'get_news_articles'],
    },
    custom_web_weather: {
      customDescription:
        'Fetch current weather context and preview screenshots for weather-centric Daily Glint task cards.',
      allowedActions: ['open', 'search'],
    },
    custom_web_youtube: {
      customDescription:
        'Read recent YouTube watch history titles/URLs to infer creator and topic preferences for proactive media/news tasks.',
      allowedActions: [
        'open',
        'search',
        'play',
        'get_transcription',
        'google_login_assist',
        'list_watch_history',
      ],
    },
    custom_web_yelp: {
      customDescription:
        'Rank nearby restaurants and extract top-dish context before any DoorDash setup step. Use the linked Yelp skill for exact sign-in and detail-extraction behavior when the direct tool path needs help.',
      allowedActions: ['open', 'find_food', 'get_restaurant_details'],
    },
    custom_spotify: {
      customDescription:
        'Use schema-supported Spotify actions including playlist search, Discovery Weekly helpers, and liked-song listing when available.',
      allowedActions: [
        'open',
        'search',
        'play',
        'search_playlists',
        'play_discovery_weekly',
        'list_discovery_weekly_tracks',
        'list_liked_songs',
      ],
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
