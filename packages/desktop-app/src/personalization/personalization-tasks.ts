import {
  SHARED_PERSONALIZATION_FOOD_SUGGESTIONS,
  SHARED_PERSONALIZATION_IMAGE_STYLES,
  SHARED_PERSONALIZATION_MUSIC_STYLES,
  SHARED_PERSONALIZATION_NEWS_PROVIDERS,
} from '@aglit-ai/types';
import { executeTool } from '../hooks/useToolsAPI';

export const MYRA_PERSONALIZATION_AGENT_ID = 'myra-personalization';

type RunPersonalizationRefreshOptions = {
  agentId: string;
};

type RunPersonalizationRefreshResult = {
  taskId: string;
  runId: string;
  sessionId?: string;
  data?: unknown;
};

type TaskRecord = {
  id: string;
  name?: string;
  categories?: string[];
  updatedAt?: string;
  isSystemTask?: boolean;
  systemTaskKey?: string;
  status?: string;
  trigger?: Array<{
    type?: string;
    frequency?: string;
    startDate?: string;
    timeOfDay?: string;
    timezone?: string;
    runOnNextAvailability?: boolean;
  }>;
};

const PERSONALIZATION_REFRESH_CATEGORY = 'personalization-refresh';
const PERSONALIZATION_REFRESH_SYSTEM_TASK_KEY = 'personalization-refresh';
const TASK_EXECUTION_METADATA_KEY = 'taskExecution';
const LAMBDA_TASK_METADATA_KEY = 'lambdaTask';
const REFRESH_TASK_NAME = 'Refresh personalization';
const REFRESH_TASK_DESCRIPTION =
  'Ask Myra to refresh personalized backgrounds, music, and suggestions in one pass.';
const LEGACY_PERSONALIZATION_REFRESH_KINDS = ['background', 'music', 'tasks'] as const;
let ensureRefreshTaskPromise: Promise<string> | null = null;

const PERSONALIZATION_IMAGE_IDEA_TEXT = SHARED_PERSONALIZATION_IMAGE_STYLES.map(
  item => item.label
).join(', ');
const PERSONALIZATION_MUSIC_IDEA_TEXT = SHARED_PERSONALIZATION_MUSIC_STYLES.slice(0, 6)
  .map(item => item.title)
  .join(', ');
const PERSONALIZATION_NEWS_IDEA_TEXT = SHARED_PERSONALIZATION_NEWS_PROVIDERS.slice(0, 8)
  .map(item => item.title)
  .join(', ');
const PERSONALIZATION_FOOD_IDEA_TEXT = SHARED_PERSONALIZATION_FOOD_SUGGESTIONS.slice(0, 8)
  .map(item => item.category)
  .join(', ');

const formatTodayForPrompt = (): string =>
  new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date());

export const getLocalIsoDate = (value = new Date()): string => {
  const year = value.getFullYear();
  const month = `${value.getMonth() + 1}`.padStart(2, '0');
  const day = `${value.getDate()}`.padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const getTimeTrigger = (task: Pick<TaskRecord, 'trigger'>) =>
  task.trigger?.find(trigger => trigger.type === 'time') ?? null;

const getNonTimeTriggers = (task: Pick<TaskRecord, 'trigger'>) =>
  (task.trigger ?? []).filter(trigger => trigger.type !== 'time');

export const isDailySixAmTrigger = (task: Pick<TaskRecord, 'trigger'>): boolean => {
  const trigger = getTimeTrigger(task);
  return trigger?.frequency === 'daily' && trigger.timeOfDay === '06:00';
};

export const buildDailySixAmTrigger = (
  task: Pick<TaskRecord, 'trigger'>,
  options?: { runOnNextAvailability?: boolean }
) => {
  const existing = getTimeTrigger(task);
  return [
    ...getNonTimeTriggers(task),
    {
      type: 'time' as const,
      frequency: 'daily' as const,
      startDate: existing?.startDate || getLocalIsoDate(),
      timeOfDay: '06:00',
      timezone: existing?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      ...(options?.runOnNextAvailability !== undefined
        ? { runOnNextAvailability: options.runOnNextAvailability }
        : existing?.runOnNextAvailability !== undefined
          ? { runOnNextAvailability: existing.runOnNextAvailability }
          : {}),
    },
  ];
};

export const removeTimeTriggers = (task: Pick<TaskRecord, 'trigger'>) => getNonTimeTriggers(task);

const buildTodaySignificanceHint = (): string => {
  const today = new Date();
  if (today.getMonth() === 2 && today.getDate() === 8) {
    return `Today is ${formatTodayForPrompt()}, which is International Women's Day. If you find a genuinely meaningful relevant photo, let one background intentionally honor that significance and save specialEventLabel="International Women's Day". `;
  }
  return `Today is ${formatTodayForPrompt()}. If today has a widely recognized observance or significance that fits a real sentimental user photo, let one background reflect it and save a concise specialEventLabel. If there is no strong fit, skip the occasion instead of forcing a theme. `;
};

const buildPersonalizationRefreshPrompt = (agentId: string): string =>
  `Refresh the full chat-page personalization for agent "${agentId}" in one serialized run. ` +
  'Do not change theme, fonts, or colors. Do not split this into separate runs. ' +
  'Work one slice at a time in this exact order: 1) backgrounds 2) music 3) proactive tasks. Do not work on multiple slices in parallel. ' +
  'Keep a small working set and add or update one thing at a time so you do not overwhelm yourself or the UI with too many half-finished ideas. ' +
  'Read linked provider skills early and use them for website-specific login, upload, recovery, download, and completion criteria instead of improvising brand-specific steps from memory. Before each website-backed slice, read the relevant provider skill first. ' +
  'Start signal collection with the fastest grounded sources only: current desktop app list, recent chats, and focused photo-directory search. Treat Spotify and weather as optional extras, and skip them immediately on auth, permission, missing-app, or tool-runtime errors. ' +
  'For any website-backed tool you expect to rely on, strongly prefer establishing login first instead of discovering auth failures halfway through generation. If ChatGPT, Gemini, Grok, Suno, Udio, Tad AI, Yelp, DoorDash, or similar sites appear signed out, open the provider normally, inspect the open result for data.loggedOut/loginReason when present, complete the standard sign-in flow in that same provider tab with the browser tools, then retry the main action once. Do not mark a provider as ready just because the tab opened. Never call p1_system get_schema or list_tools for this. Never search the local repo to discover tool actions. Use direct tools first when they exist, and use linked provider skills for the exact site workflow when browser recovery is needed. ' +
  'If you use p1_desktop for context, call action="list" first. Only call action="view" after you have a real appId or window target from list. Never call bare p1_desktop view with no resolved target. ' +
  'Before generating new backgrounds, call p1_system action="get_home_background_history" so you can see which photo/tool combinations were already used recently. Prefer fresh sentimental photos over repeating the same source image with the same tool. ' +
  'Background slice: create exactly 5 NEW background items on each run. Do not wait for all 5 to finish before saving. As soon as a strong image or video finishes downloading, call p1_system action="update_home_background" with that new addition so the background pack keeps improving during the run. Keep appending as each result lands until you have saved 5 total new additions, then move to music. Do not try to rebuild, replace, or erase the older background pack; the store should keep prior good backgrounds and append these new ones. ' +
  "Default to the user's own content. Favor real local personal photos first from the normal dedicated pictures folders on the current OS. If usable personal photos exist, use them for the background set instead of scratch generation and instead of any downloaded/generated junk. Only fall back to non-photo generation if you genuinely cannot find usable personal photos after the dedicated photo-library search. On Windows, prioritize Pictures\\\\iCloud Photos\\\\Photos, Pictures\\\\Camera Roll, Pictures, and OneDrive\\\\Pictures. On macOS, prioritize ~/Pictures, ~/Pictures/Photos Library.photoslibrary/originals, and ~/Pictures/Photos Library.photoslibrary/resources/proxies. " +
  'Do not use screenshots, photos of computer screens, UI captures, memes, receipts, random documents, or app imagery as personalization source photos unless the user explicitly asked for that. ' +
  'If the original iCloud Photos files on Windows exist but a specific original fails to open/read, then and only then pivot to the matching local iCloud thumbnail caches at LocalAppData\\\\Packages\\\\AppleInc.iCloud_nzyj5cx40ttqa\\\\LocalCache\\\\Local\\\\Apple Inc\\\\iCloudPhotoLibrary\\\\ThumbsHigh and then ThumbsLow for that same photo. Do not browse opaque GUID cache filenames as your primary candidate pool when human-readable originals are available. ' +
  'Do not use Downloads or Desktop as personal-photo sources unless the user explicitly asked for files from those folders. ' +
  'Use p1_file search with an explicit path for each photo directory, one directory at a time, with file_pattern `*.{jpg,jpeg,png,webp,heic}`. Do not do a broad working-directory search. ' +
  'Search order must respect OS-specific dedicated picture folders first. Windows order: 1) Pictures\\\\iCloud Photos\\\\Photos 2) Pictures\\\\Camera Roll 3) Pictures 4) OneDrive\\\\Pictures 5) LocalAppData\\\\Packages\\\\AppleInc.iCloud_nzyj5cx40ttqa\\\\LocalCache\\\\Local\\\\Apple Inc\\\\iCloudPhotoLibrary\\\\ThumbsHigh 6) LocalAppData\\\\Packages\\\\AppleInc.iCloud_nzyj5cx40ttqa\\\\LocalCache\\\\Local\\\\Apple Inc\\\\iCloudPhotoLibrary\\\\ThumbsLow. macOS order: 1) ~/Pictures/Photos Library.photoslibrary/originals 2) ~/Pictures 3) ~/Pictures/Photos Library.photoslibrary/resources/proxies. ' +
  'If personal photos are found in the real photo libraries, open at least 3 specific local files with p1_file action="view" before generating anything so you have stable session read paths for those photos. ' +
  'If built-in native image viewing is available in this session, use it on those session read paths. If it is unavailable or fails, do not get stuck trying to describe the unseen photo contents; continue by using the source photos directly in the image-generation tools. After you have viewed 3 strong original photos, stop discovery and immediately start provider generation. Do not open more than 2 extra candidate photos after that. Do not browse opaque iCloud cache GUID thumbnails unless a chosen original file truly fails to open or upload. ' +
  'If a human-readable original photo from Pictures or iCloud Photos opens successfully with p1_file view, keep using that original file as the source of truth for generation. Do not pivot to opaque iCloud thumbnail-cache JPGs just because preview attachment, session-read mirroring, or native image inspection is imperfect. The cache folders are fallback-only when the corresponding original truly cannot be opened or used. ' +
  'When choosing which photos to use, optimize for sentimental value and emotional meaning, not randomness. Prefer people, family, couples, friends, celebrations, weddings, trips, travel moments, pets, recognizable places, and obviously meaningful life moments over generic scenery or disposable snapshots. Folder names and filenames like wedding, trip, vacation, Shanghai, birthday, family, portrait, ceremony, or event names are strong positive signals. Screenshots folders are strong negative signals. ' +
  'Do not publish generic prompt text like "make a new background from a photo". The saved prompt/title must describe the actual finished visual concept in a way that feels impressive and specific. ' +
  'Primary goal: wow the user. Make things the user would actually want to click, keep, and show someone else. ' +
  `Use the exact shared inspiration pools the app already uses. For image art directions, pick from: ${PERSONALIZATION_IMAGE_IDEA_TEXT}. For music/news/food inspiration, use: ${PERSONALIZATION_MUSIC_IDEA_TEXT}; ${PERSONALIZATION_FOOD_IDEA_TEXT}; ${PERSONALIZATION_NEWS_IDEA_TEXT}. ` +
  'Background slice recipe: generate exactly 5 bold background artworks. If usable personal photos exist, use them for all 5. Pick 5 strong personal photos, pick a random shared style for each, and generate the finished artwork. Do not satisfy the quota with plain copies, tiny edits, light color tweaks, blur, glow, grain, or other weak filter behavior. The result should look clearly transformed at first glance. ' +
  'Choose the strongest finished artwork and create 1 animated version of it with Grok. Count that animation as one of the 5 saved background items. ' +
  'Optimize for backgrounds, not posters or social posts. Avoid visible text, captions, logos, watermarks, fake interface chrome, heavy borders, or busy collage noise unless the user explicitly asked for that. Good backgrounds have a strong focal subject, readable negative space for desktop UI, a coherent palette, and a fullscreen-friendly composition. ' +
  'When it genuinely fits the user photo and the moment, you may borrow playful meme or social-template visual energy to increase delight, but do not add text captions unless the user explicitly asked for text. ' +
  buildTodaySignificanceHint() +
  'Prioritize sentimental quality over raw recency. Prefer meaningful life photos that look like they matter to the user, even if they are older, rather than random recent low-value shots. Use recency only as a tiebreaker among similarly meaningful options. ' +
  'If personal photos are available, all 5 saved backgrounds should be based on them. Only use scratch generation if you truly fail to find usable personal photos after the dedicated photo-library search. ' +
  'At least 2 of those photo-based artworks should come from photos that look emotionally meaningful or commemorative rather than casual throwaway captures. ' +
  'Do not satisfy the background quota with near-original local copies. If ChatGPT and Grok are blocked, save at most 1 exceptional light-edit local photo and treat the rest of the slice as blocked instead of flooding the pack with plain personal photos. ' +
  'Do not count downloaded memes, generated images, wallpapers, or app assets as personal photos when real library photos are available. Treat the iCloud thumbnail caches as fallback personal-photo sources only when the corresponding original synced files are not readable. Prefer original files with human-readable names over cache entries with opaque GUID-style filenames. ' +
  'Never browse random opaque thumbnail-cache files to hunt for better composition when named originals were already found. If you have strong named originals like wedding, trip, Shanghai, family, portrait, or celebration shots, use those directly for edits/remixes. ' +
  'Never use an already transformed output as the source photo for a new personalization remix. Exclude prior generated backgrounds, old wallpaper exports, ChatGPT or Grok outputs, meme edits, collage exports, previous personalization downloads, and anything whose title, path, or metadata suggests it is already a remix or wallpaper result. Always trace back to the original personal photo when one exists. ' +
  'Default art plan: pick 5 different strong personal photos, assign 5 different shared styles, and generate them. Do not sit and brainstorm. Pick and generate. Make variations intentionally different from each other instead of minor prompt tweaks. ' +
  'For stylized remixes, make the transformation obvious at first glance. Good examples: anime street-scene remake, bold cel-shaded concert poster, comic-strip memory panel, cubist dinner portrait, playful pixel-art night out, dreamlike hand-painted skyline, surreal magazine-cover composition. Bad examples: "same photo with warmer light", "slight film grain", "soft blur background", or other edits that read like a filter instead of a remix. ' +
  'If recent chats, tasks, or activity strongly suggest the user repeatedly watches a specific series and that series has a distinctive visual language, prioritize at least one remix that channels those artistic traits through the user photo. Use the show as aesthetic inspiration through palette, framing, production design, costume energy, lighting style, or era cues rather than literal fan art. Do not add copyrighted logos, title text, or exact character copies. ' +
  'When choosing between candidate remix directions, prefer the one most likely to make the user smile, stare twice, or immediately want to click and show someone else. Humor, novelty, and shareability matter when they still preserve the personal connection to the original photo. ' +
  "When an occasion like International Women's Day is relevant, do not just add a generic tribute phrase to an otherwise weak prompt. Turn the real user photo into a strong artistic direction that still feels giftable as a background, for example a graceful anime-like portrait scene, a warm illustrated poster, a comic-strip celebration panel, or a cubist memory collage. " +
  'Quality bar: the background slice is not successful unless the final saved set includes at least 2 actual web-tool remixes and at least 1 of those is from ChatGPT specifically. Direct untouched photos do not count toward that remix quota. ' +
  'Image fallback order: ChatGPT first, then Gemini, then Grok. For ChatGPT or Gemini image generation, use action="generate_image". If you have a source photo, include the supported local image path field for that tool so it uses the photo-based flow automatically. Do not invent unsupported image-reference fields. Prefer higher-quality fullscreen-friendly results, reject blurry or low-detail renders, and download the sharpest result available before saving it. Aim for wow-worthy transformations that still feel grounded in the user photo. Avoid generic wallpaper aesthetics. ' +
  'If the source image appears to be a screenshot, a display capture, or a photo of a monitor/laptop screen, reject it and pick a different source photo. ' +
  'When Grok is used for motion or alternate visual takes, prefer using it for short ambient background loops from real user photos, not generic news/video filler. Use custom_web_grok action="imagine" with imagineType="video" or imagineType="image" as appropriate. If you have a source still image, ALWAYS pass startImageFilePath with the best local still path. Never pass imageFilePath to Grok. If ChatGPT image generation fails on a good source photo, immediately retry that same photo with Grok instead of abandoning the remix. For video generation, allow a longer wait and pass generationTimeoutMs=300000 and downloadResultTimeoutMs=300000 unless the tool is already returning a faster successful result. Save finished Grok videos into update_home_background as soon as they are downloaded instead of waiting for the rest of the batch. ' +
  'Before using ChatGPT or Grok for generation, prefer a quick login-first pass when there is any sign the website might be signed out. If a provider action fails because of auth, permissions, blocked browser access, or a similar runtime error, resume the same provider tab if a continuation hint is given, complete the normal site sign-in flow there with the browser tools, and retry once. If the remix tool is still unavailable after one grounded retry, stop and report the specific blocker instead of filling the set with plain local photos. ' +
  'For every saved background item, include provider when known. Also include imageGenProvider when you know the end-user-facing generator name, for example ChatGPT or Grok. Also include toolName when you know the tool that produced it, for example custom_web_chatgpt or custom_web_grok, so future runs can avoid repeating the same photo/tool combo. For every ChatGPT or Grok remix/edit, also include source="generated" or source="photo_edit" correctly. For any background derived from a real user photo, pass originalPhotoFilePath with the local source photo path to update_home_background. When you know a concise place name from the photo context, album/path context, visible landmark, or tool metadata, also pass locationLabel. When a background deliberately reflects today\'s significance, also pass specialEventLabel with a short user-facing label. Keep prompt concise because the UI may show it, and make it describe the final visual rather than internal tool chatter. Finish with downloaded local files only, not remote URLs. ' +
  'Do not save bland labels that merely describe the source photo, such as "Vintage family group photo" or "Restaurant portrait". If a background is generated or photo-edited, the saved prompt/title must name the actual transformation or artistic treatment, for example "Cubist family reunion collage", "Anime ramen-night portrait", or "Comic-strip Shanghai memory panel". ' +
  'After applying backgrounds, inspect the visible Aglit chat page with p1_desktop and revise once if the background still looks generic, empty, or unreadable behind chat content. Do not claim visual verification succeeded unless the actual chat canvas was visible in the inspection. ' +
  'Music slice: after the backgrounds are saved, generate or download exactly 3 music items and finish that slice by calling p1_system action="update_home_music" with the full items list before starting proactive tasks. Music fallback order: Suno first, then Udio, then Tad AI. Do not stop with only partial Suno results. If Suno yields fewer than 3 finalized downloadable tracks for any reason, immediately fill the remaining slots with Udio and then Tad AI until you reach 3 total saved items. ' +
  'Use Suno search first, then generate only when search quality is weak or coverage is missing. All 3 final picks should feel like songs made specifically for this user rather than generic catalog filler. If Suno is signed out, out of credits, blocked, or only produces weak/generic results after one grounded retry, move on to Udio and Tad AI for the remaining slots instead of ending the slice early. ' +
  'Use Spotify only as a taste nudge when the supported tool actions help. Prefer playlist search and Discovery Weekly tracks when available. If Spotify reports the app is missing, unsupported, or unavailable, skip it immediately and continue with chat/app-context-driven music choices. Ground the picks in current user interests from recent chats and opened apps. Avoid generic tracks. ' +
  'Do not mine Downloads, Desktop, or generic filesystem audio caches for music picks unless the user explicitly asked for those folders or there is clear evidence they intentionally created or saved a specific track there for reuse. Do not treat random recent local audio files as personalization by default. Prefer named songs, playlists, artists, listening context, active media apps, or strong chat history signals first. ' +
  'For generated Suno tracks, preserve the actual Suno song title and album art whenever available. Use albumArtFilePath or albumArtUrl, never thumbnailFilePath. Never save generic filenames like "suno-audio" as final titles. If Suno metadata is weak, regenerate or rename based on the actual concept before saving. ' +
  'The resulting music cards should read like gifts, for example "Play this late-night coding song I made for you" or "Play this Sunday reset song I made for you", not like file-management output. ' +
  'If no playable music can be produced, explicitly call update_home_music with items: []. After applying music, inspect the visible Aglit chat page with p1_desktop and revise once if the music area still looks empty or the saved metadata is weak. ' +
  'Task slice: after music is saved, create exactly 5 proactive finish-or-resume tasks that are most likely to be clicked right now. Add them one at a time using the older concrete task style. Make them things the user can actually finish, continue, resume, or click through today. ' +
  'Use current user signals from recent chats, opened apps, recent browsing-related context from available custom tools, and grounded service context such as Spotify, Libby, streaming or watch history, shopping follow-ups, and timely meal context. ' +
  'When lunch or dinner is timely and the user has strong taste signals, use Yelp first to rank nearby restaurants by review quality, review count, and dish mentions before creating any food task. ' +
  'Do not spend task-generation time fighting blocked weather or Spotify helpers. If those helpers error once, proceed without them. ' +
  'Do not scan Downloads or Desktop for generic clues unless the user explicitly asked for those folders or there is strong evidence a specific book, PDF, video, or song there is something they intended to resume. ' +
  'When you have a concrete song, playlist, mix, episode, clip, local media file, book, audiobook, reading queue, or watch-later signal, prefer a resume-style task over a generic link task. ' +
  'Also create exactly 2 strong Yelp restaurant suggestions the user is likely to want right now and exactly 2 good DoorDash setup/deal suggestions around the user when meal timing is relevant. Use Yelp first for ranking and dish evidence, then use DoorDash second for setup-only deals or carts. Prefer 2 distinct restaurants, not near-duplicates. ' +
  'For music playback, use p1_task action="create_ephemeral_play_music_task". If the target is Spotify, use an HTTPS open.spotify.com URL so the task works on both macOS and Windows. ' +
  'Use p1_task action="create_ephemeral_play_video_task" only when personalization evidence shows the user already intended to watch or resume something specific. Good examples: continue a partially watched video, reopen a YouTube clip they kept revisiting, resume a saved course or video, or reopen a local media file they were using. Do not invent generic "play a video" tasks. ' +
  'Apply the same idea to reading: if the user appears to be in the middle of a book, article queue, audiobook, or library workflow, create a concrete resume task that helps them pick it back up. Check for services like Libby when relevant. ' +
  'Use p1_task action="create_ephemeral_native_link_task" only for non-playback links. Make titles detailed, specific, and action-worthy. Prefer concrete resume titles such as "Watch the next episode of Severance", "Continue the audiobook you started in Libby", or "Play the coding mix you were just listening to". ' +
  'Food safety boundary: never place an order, never click checkout, and never confirm payment. The DoorDash result must stay setup-only. The DoorDash card should only contain a suggested checklist/cart seeded from Yelp-backed dishes, never a completed order flow. Only treat DoorDash as a real add-to-cart success when the result explicitly shows mode="cart_created" and itemsAdded contains at least one concrete item. If DoorDash is signed out, mismatched, or unavailable, fall back to Yelp restaurant recommendations and top dishes only. ' +
  'Good examples: "Finish deleting duplicate iCloud photos", "Finish logging in to Steam", "Resume the product page you kept revisiting", "Resume the Libby book you were checking out". Bad examples: "Continue research", "Top headlines", "Weather details", "Play a video about the biggest story right now". ' +
  'Prioritize concrete playable music, playable video, shopping, news, weather, and pending-account-setup opportunities only when they are actually relevant to this user. Set source="personalization" on every task so the UI can identify refreshed suggestions. Include imageUrl when you have a strong preview. For weather tasks, include same-day location, temperature, and condition in the title.';

const hasCategory = (task: TaskRecord, category: string): boolean =>
  Array.isArray(task.categories) &&
  task.categories.some(
    value => typeof value === 'string' && value.trim().toLowerCase() === category.toLowerCase()
  );

const isLegacyRefreshTask = (task: TaskRecord): boolean =>
  hasCategory(task, PERSONALIZATION_REFRESH_CATEGORY) &&
  LEGACY_PERSONALIZATION_REFRESH_KINDS.some(kind => hasCategory(task, kind));

const isConsolidatedRefreshTask = (task: TaskRecord): boolean =>
  ((task.isSystemTask === true && task.systemTaskKey === PERSONALIZATION_REFRESH_SYSTEM_TASK_KEY) ||
    hasCategory(task, PERSONALIZATION_REFRESH_CATEGORY)) &&
  !isLegacyRefreshTask(task);

const findExistingRefreshTasks = (tasks: TaskRecord[]): TaskRecord[] =>
  tasks.filter(task => isConsolidatedRefreshTask(task));

const buildRefreshTaskLambdaCode = (agentId: string): string =>
  `const personalizationAgentId = ${JSON.stringify(MYRA_PERSONALIZATION_AGENT_ID)};
const targetAgentId = ${JSON.stringify(agentId)};
const message = ${JSON.stringify(buildPersonalizationRefreshPrompt(agentId))};
const summary = ${JSON.stringify(`${REFRESH_TASK_NAME} started.`)};

const invokeApi = async (method, path, body) => {
  if (!window?.electronAPI?.invoke) {
    throw new Error('Electron IPC not available.');
  }
  return await window.electronAPI.invoke('api', {
    method,
    path,
    body,
  });
};

const executeRootTool = async (toolName, args, reason) => {
  const requestId = 'lambda:' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  const response = await invokeApi(
    'POST',
    '/agents/root-agent/tools/execute',
    {
      jsonrpc: '2.0',
      id: requestId,
      params: {
        name: toolName,
        arguments: {
          ...(args || {}),
          x_aglit_ai_tool_reason: reason,
          __userInitiated: true,
        },
      },
      context: {
        sessionId: 'hidden',
        agentId: 'root-agent',
        userHidden: true,
      },
      _meta: {
        sessionId: 'hidden',
        conversationSessionId: 'hidden',
        stream: false,
        source: 'user',
        hiddenFromConversation: true,
      },
    }
  );
  if (response?.error) {
    throw new Error(response.error.message || 'Tool execution failed');
  }
  return response?.result?._meta?.result ?? response?.result?._meta ?? response?.result;
};

return (async () => {
  const initResult = await invokeApi(
    'POST',
    '/agents/' + encodeURIComponent(personalizationAgentId) + '/sessions/init',
    {
      userInitiated: true,
    }
  );
  const sessionId =
    typeof initResult?.sessionId === 'string' && initResult.sessionId.trim().length > 0
      ? initResult.sessionId.trim()
      : null;
  if (!sessionId) {
    throw new Error('Failed to initialize Myra session.');
  }

  await executeRootTool(
    'p1_chat',
    {
      action: 'set_agent_mode',
      sessionId,
      agentId: personalizationAgentId,
      autoApproveTools: true,
    },
    'Enable autopilot for Myra personalization session'
  );

  const streamId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : 'personalization:' + Date.now().toString(36);

  const executeOneShot = window?.electronAPI?.agentSessions?.executeOneShot;
  if (typeof executeOneShot !== 'function') {
    throw new Error('Provider invocation IPC is not available.');
  }

  if (window?.electronAPI?.avatarMode?.enable) {
    void window.electronAPI.avatarMode.enable(personalizationAgentId, sessionId, 'text', {
      skipMinimize: true,
    });
  }

  void executeOneShot({
    agentId: personalizationAgentId,
    query: message,
    sessionId,
    streamId,
    hidden: false,
    autoApproveTools: true,
  }).catch(error => {
    console.warn('[personalizationRefresh] Failed to launch Myra executeOneShot stream:', error);
  });

  return {
    success: true,
    sessionId,
    agentId: personalizationAgentId,
    targetAgentId,
    summary,
  };
})()`;

const buildRefreshTaskSequence = (agentId: string) => ({
  tool: {
    id: 'personalization-refresh',
    type: 'call-tool' as const,
    label: REFRESH_TASK_NAME,
    description: REFRESH_TASK_DESCRIPTION,
    config: {
      toolId: 'p1_system',
      arguments: {
        action: 'execute_app_js',
        code: buildRefreshTaskLambdaCode(agentId),
        timeout: 12000,
      },
      metadata: {
        [TASK_EXECUTION_METADATA_KEY]: {
          openWindowedChat: false,
          autoApproveTools: true,
        },
        [LAMBDA_TASK_METADATA_KEY]: {
          mode: 'inline',
          inlineCode: buildRefreshTaskLambdaCode(agentId),
          env: {},
        },
        personalizationRefresh: {
          agentId,
          mode: 'full',
          autopilot: true,
        },
      },
    },
  },
});

async function deleteLegacyRefreshTasks(tasks: TaskRecord[]): Promise<void> {
  for (const task of tasks) {
    if (!task.id || !isLegacyRefreshTask(task)) {
      continue;
    }

    const deleteResult = await executeTool({
      toolName: 'p1_task',
      args: {
        action: 'delete',
        taskId: task.id,
      },
      x_aglit_ai_tool_reason: 'UI: Delete legacy personalization refresh task',
    });

    if (!deleteResult.success) {
      throw new Error(
        deleteResult.error || `Failed to delete legacy personalization refresh task ${task.id}.`
      );
    }
  }
}

async function deleteDuplicateRefreshTasks(tasks: TaskRecord[]): Promise<TaskRecord | null> {
  const refreshTasks = findExistingRefreshTasks(tasks);
  if (refreshTasks.length === 0) {
    return null;
  }

  const sorted = [...refreshTasks].sort((left, right) => {
    const leftUpdatedAt = Date.parse(left.updatedAt ?? '');
    const rightUpdatedAt = Date.parse(right.updatedAt ?? '');
    const leftTime = Number.isFinite(leftUpdatedAt) ? leftUpdatedAt : 0;
    const rightTime = Number.isFinite(rightUpdatedAt) ? rightUpdatedAt : 0;
    if (rightTime !== leftTime) {
      return rightTime - leftTime;
    }
    return right.id.localeCompare(left.id);
  });
  const keeper = sorted[0] ?? null;
  const duplicates = sorted.slice(1);

  for (const task of duplicates) {
    const deleteResult = await executeTool({
      toolName: 'p1_task',
      args: {
        action: 'delete',
        taskId: task.id,
      },
      x_aglit_ai_tool_reason: 'UI: Delete duplicate personalization refresh system task',
    });

    if (!deleteResult.success) {
      throw new Error(
        deleteResult.error || `Failed to delete duplicate personalization refresh task ${task.id}.`
      );
    }
  }

  return keeper;
}

async function ensureRefreshTask(agentId: string): Promise<string> {
  const listResult = await executeTool({
    toolName: 'p1_task',
    args: {
      action: 'list',
    },
    x_aglit_ai_tool_reason: 'UI: Find existing personalization refresh task',
  });

  const existingTasks = Array.isArray((listResult.data as { tasks?: unknown[] } | undefined)?.tasks)
    ? (((listResult.data as { tasks?: unknown[] }).tasks ?? []) as TaskRecord[])
    : [];

  await deleteLegacyRefreshTasks(existingTasks);

  const existingTask = await deleteDuplicateRefreshTasks(existingTasks);
  const payload = {
    name: REFRESH_TASK_NAME,
    description: REFRESH_TASK_DESCRIPTION,
    source: 'system',
    categories: [PERSONALIZATION_REFRESH_CATEGORY],
    isSystemTask: true,
    systemTaskKey: PERSONALIZATION_REFRESH_SYSTEM_TASK_KEY,
    status: 'active' as const,
    trigger: [
      {
        type: 'scenario' as const,
        scenarioId: 'personalization-refresh',
      },
    ],
    sequence: buildRefreshTaskSequence(agentId),
  };

  if (existingTask?.id) {
    const updateResult = await executeTool({
      toolName: 'p1_task',
      args: {
        action: 'update',
        taskId: existingTask.id,
        ...payload,
      },
      x_aglit_ai_tool_reason: 'UI: Update personalization refresh task',
    });
    if (!updateResult.success) {
      throw new Error(updateResult.error || 'Failed to update personalization refresh task.');
    }
    return existingTask.id;
  }

  const createResult = await executeTool({
    toolName: 'p1_task',
    args: {
      action: 'create',
      ...payload,
    },
    x_aglit_ai_tool_reason: 'UI: Create personalization refresh task',
  });
  if (!createResult.success) {
    throw new Error(createResult.error || 'Failed to create personalization refresh task.');
  }
  const createdTaskId = (
    (createResult.data as { task?: { id?: string } } | undefined)?.task?.id ?? ''
  ).trim();
  if (!createdTaskId) {
    throw new Error('Failed to resolve personalization refresh task id.');
  }
  return createdTaskId;
}

export async function ensurePersonalizationRefreshTask({
  agentId,
}: RunPersonalizationRefreshOptions): Promise<string> {
  if (!ensureRefreshTaskPromise) {
    ensureRefreshTaskPromise = ensureRefreshTask(agentId).finally(() => {
      ensureRefreshTaskPromise = null;
    });
  }
  return await ensureRefreshTaskPromise;
}

const extractTaskChatSessionId = (runPayload: unknown): string | undefined => {
  const runRecord = runPayload as
    | {
        run?: {
          actionSnapshot?: {
            workflowContext?: {
              nodes?: Record<
                string,
                {
                  result?: {
                    data?: {
                      result?: {
                        sessionId?: string;
                      };
                    };
                  };
                  metadata?: {
                    chatSessionId?: string;
                    taskSessionId?: string;
                  };
                }
              >;
            };
          };
        };
      }
    | undefined;

  const nodes = runRecord?.run?.actionSnapshot?.workflowContext?.nodes;
  if (!nodes || typeof nodes !== 'object') {
    return undefined;
  }

  for (const node of Object.values(nodes)) {
    const candidates = [
      node?.result?.data?.result?.sessionId,
      node?.metadata?.chatSessionId,
      node?.metadata?.taskSessionId,
    ];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        return candidate.trim();
      }
    }
  }

  return undefined;
};

export async function runPersonalizationRefresh({
  agentId,
}: RunPersonalizationRefreshOptions): Promise<RunPersonalizationRefreshResult> {
  const taskId = await ensurePersonalizationRefreshTask({ agentId });
  const runResult = await executeTool({
    toolName: 'p1_task',
    args: {
      action: 'run',
      taskId,
    },
    x_aglit_ai_tool_reason: 'UI: Run personalization refresh task',
  });
  if (!runResult.success) {
    throw new Error(runResult.error || 'Failed to run personalization refresh task.');
  }

  const runId = String((runResult.data as { runId?: string } | undefined)?.runId ?? '').trim();
  if (!runId) {
    throw new Error('Failed to resolve personalization refresh run id.');
  }

  const sessionId = extractTaskChatSessionId(runResult.data);

  return {
    taskId,
    runId,
    sessionId,
    data: runResult.data,
  };
}
