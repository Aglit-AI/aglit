export type SeedSkillPresetKind = 'website' | 'app' | 'general';

export interface SeedSkillActionPreset {
  id: string;
  name: string;
  description: string;
  content: string;
  tags: string[];
}

export interface SeedSkillPreset {
  id: string;
  name: string;
  description: string;
  kind: SeedSkillPresetKind;
  website?: string;
  appId?: string;
  tags: string[];
  content: string;
  actions: SeedSkillActionPreset[];
}

interface BasicWebsiteSeedSpec {
  id: string;
  name: string;
  website: string;
  tags?: string[];
  actions: string[];
  actionUrls?: Record<string, string>;
}

const toBaseUrl = (website: string): string =>
  website.startsWith('http://') || website.startsWith('https://') ? website : `https://${website}`;

const splitActionTokens = (value: string): string[] =>
  value
    .split(/[_-]+/)
    .map(token => token.trim().toLowerCase())
    .filter(Boolean);

const formatActionLabel = (value: string): string =>
  splitActionTokens(value)
    .map(token => token.charAt(0).toUpperCase() + token.slice(1))
    .join(' ');

const withReturnDataFormat = (instructions: string, format: string): string =>
  `${instructions}\n\nReturn data format:\n${format}`;

const OPEN_RETURN_FORMAT = `{
  "page": {
    "url": "<current url>",
    "title": "<page title>",
    "windowId": "<window id>",
    "appId": "<app id>"
  }
}`;

const SEARCH_RESULTS_RETURN_FORMAT = `{
  "query": "<search query>",
  "results": [
    {
      "rank": 1,
      "title": "<result title>",
      "url": "<result url>",
      "snippet": "<result summary>",
      "source": "<site/source>"
    }
  ]
}`;

const NEWS_RETURN_FORMAT = `{
  "articles": [
    {
      "headline": "<headline>",
      "url": "<article url>",
      "publishedAt": "<timestamp when visible>",
      "source": "<publisher>",
      "summary": "<short summary>"
    }
  ]
}`;

const ISSUE_RESULTS_RETURN_FORMAT = `{
  "query": "<search query>",
  "issues": [
    {
      "id": "<issue id>",
      "title": "<issue title>",
      "status": "<status>",
      "assignee": "<assignee>",
      "project": "<project>",
      "priority": "<priority>",
      "url": "<issue url>"
    }
  ]
}`;

const LOG_RESULTS_RETURN_FORMAT = `{
  "query": "<log query>",
  "logs": [
    {
      "timestamp": "<event time>",
      "source": "<service/source>",
      "severity": "<level>",
      "message": "<excerpt>",
      "traceId": "<trace/request id when present>"
    }
  ]
}`;

const EVENTS_RETURN_FORMAT = `{
  "events": [
    {
      "title": "<event title>",
      "time": "<time range>",
      "attendees": ["<attendee>"],
      "location": "<location when visible>"
    }
  ]
}`;

const MESSAGE_RESULTS_RETURN_FORMAT = `{
  "messages": [
    {
      "sender": "<sender>",
      "subjectOrThread": "<subject/thread>",
      "timestamp": "<message time>",
      "url": "<message/thread url when visible>"
    }
  ]
}`;

const FOOD_RESULTS_RETURN_FORMAT = `{
  "query": "<food/cuisine query>",
  "stores": [
    {
      "name": "<store name>",
      "rating": "<rating>",
      "etaMinutes": "<eta>",
      "deliveryFee": "<fee>",
      "url": "<store url>"
    }
  ],
  "items": [
    {
      "store": "<store name>",
      "name": "<item name>",
      "price": "<item price>"
    }
  ]
}`;

const TRANSCRIPTION_RETURN_FORMAT = `{
  "video": {
    "id": "<video id when known>",
    "url": "<video url>",
    "title": "<video title>"
  },
  "transcript": [
    {
      "startSec": 0.0,
      "endSec": 2.5,
      "text": "<caption text>"
    }
  ],
  "transcriptFilePath": "<saved path when transcript is long>"
}`;

const CONVERSATION_RESULTS_RETURN_FORMAT = `{
  "query": "<search text>",
  "conversations": [
    {
      "title": "<conversation title>",
      "url": "<conversation url when visible>",
      "updatedAt": "<timestamp when visible>",
      "snippet": "<matching excerpt>"
    }
  ]
}`;

const SECTION_ROWS_RETURN_FORMAT = `{
  "section": "<section name>",
  "items": [
    {
      "title": "<row/card title>",
      "url": "<row/card link>",
      "status": "<status when visible>",
      "metadata": "<extra key info>"
    }
  ]
}`;

const CHATGPT_SHARED_GUIDANCE = [
  'Prefer `custom_web_chatgpt` first only for explicitly ChatGPT-specific tasks when that tool is available. For provider-native image generation/editing requests, use `imagegen` first and treat ChatGPT as a fallback only when imagegen is unavailable or blocked.',
  'Reuse the current ChatGPT tab when possible. Stay in the same conversation or Images workspace unless the page is clearly broken.',
  'Work in Chrome when possible. ChatGPT upload flows, images mode, and Google account chooser handling are most stable there.',
  'Treat login gates, consent dialogs, and plan or upsell prompts separately. Clear only obvious consent UI; do not accept upgrade prompts unless the user asked for that.',
  'For visible blockers, inspect controls under `button`, `a`, `[role="button"]`, `[role="link"]`, `[aria-label]`, and controls inside `[role="dialog"]`.',
  'If ChatGPT is logged out, search for controls whose text, `aria-label`, or `title` contains `log in`, `login`, `sign in`, or `continue`.',
  'For Google provider login, click a control whose text, `aria-label`, or `title` contains `google` and one of `continue`, `sign in`, `log in`, or `login`.',
  'For Google AccountChooser pages, scan `[data-identifier], [data-email], div[role="link"], a[role="link"], li[role="link"], div[role="button"], button` and extract emails from attributes or visible text.',
  'If Google AccountChooser lands on a bad-request page, recover by navigating to `https://accounts.google.com/AccountChooser` and retrying the selection.',
  'For uploads, click the visible add/upload/attach/photo control first so the real file input is mounted before selecting a file.',
  'After a file select, verify attachment evidence exists before submitting: a mounted file input with `files.length > 0`, an attachment chip, a thumbnail, or a pending upload indicator.',
  'For image output through ChatGPT fallback, do not treat an in-progress placeholder as success. Wait for the assistant turn and the final image element or downloadable asset.',
  'ChatGPT image generation and edits often take a while. If `custom_web_chatgpt` already returned a `windowId` or tab, keep checking that same returned tab/window for the final image before declaring failure or starting a duplicate fallback flow.',
].join('\n');

const CHATGPT_PROMPT_GUIDANCE = [
  'Open `https://chatgpt.com` or reuse the current ChatGPT conversation if it already matches the request.',
  'If the composer is not visible, click `New chat` first or recover by opening `https://chatgpt.com/`.',
  'Find the main composer using the first matching selector: `textarea`, `[contenteditable="true"]`, or `div[role="textbox"]`.',
  'Enter the prompt exactly once. If the composer already contains stale text unrelated to the current request, clear it before typing.',
  'Submit using Enter only when the composer supports it without adding a newline. Otherwise click the first enabled send button whose text or `aria-label` contains `send`.',
  'Wait for the assistant response to finish before reporting success.',
].join('\n');

const CHATGPT_IMAGE_UPLOAD_GUIDANCE = [
  'Start in a fresh or clearly relevant ChatGPT conversation and clear login or consent blockers first.',
  'If an Images mode toggle or model picker is visible for image generation/editing, enable the images-focused mode before submitting.',
  'Click a visible upload trigger before attaching the file. Search `button`, `[role="button"]`, `label`, `[data-testid]`, and `[aria-label]` for text containing `upload`, `attach`, `image`, `photo`, `file`, `plus`, or `add`.',
  'Then search for file inputs in this order: `input[data-aglit-chatgpt-upload]`, `input[type="file"][accept*="image" i]`, `input[type="file"][accept*="png" i]`, `input[type="file"][accept*="jpeg" i]`, `input[type="file"][data-testid*="upload" i]`, then `input[type="file"]`.',
  'Prefer native file selection first. Only use a JS/DataTransfer fallback when a real file input exists and the file is small enough for that fallback to be safe.',
  'After attaching the file, verify attachment evidence before continuing: matching file input with `files.length > 0`, attachment thumbnail, upload chip, or a clear pending-upload state in the composer.',
  'If ChatGPT rejects the image as duplicate or the attachment disappears, clear stale attachments and retry once in the same chat before starting over.',
].join('\n');

const SUNO_SHARED_GUIDANCE = [
  'Prefer `custom_web_suno` first for Suno tasks when that tool is available. Use this skill to continue or recover with direct browser/desktop steps when the custom tool needs help.',
  'Reuse the existing Suno tab or window whenever possible. Keep working in the same song, create, or library tab instead of starting over unless the page is clearly broken.',
  'Work in Chrome when possible. Suno flows and Google account chooser handling are most stable there.',
  'If the song is based on an article, news story, webpage, or attached text, read the source content first and carry forward concrete facts, names, places, stakes, and tone. Do not generate from a headline or search snippet alone when fuller source text is available.',
  'Treat login, consent, and upgrade blockers separately: a sign-in gate should trigger the login actions; a TOS or consent modal should be dismissed only if it is a clear Suno consent step; an upgrade or paywall should not be accepted silently.',
  'For visible blockers, inspect buttons and links under `button`, `a`, `[role="button"]`, `[role="link"]`, and buttons inside `[role="dialog"]`. Match text, `aria-label`, and `title`.',
  'For TOS and consent banners, prefer buttons whose combined text contains `accept`, `agree`, `continue`, `got it`, or `dismiss`, but only when the surrounding dialog is clearly Suno consent, cookie, or TOS UI.',
  'If Suno shows a sign-in gate, search for a visible control whose text, `aria-label`, or `title` contains `log in`, `login`, or `sign in`.',
  'For Google provider login, click a control whose text, `aria-label`, or `title` contains both `google` and one of `continue`, `sign in`, `log in`, or `login`.',
  'For Google account chooser pages, scan `[data-identifier], [data-email], div[role="link"], a[role="link"], li[role="link"], div[role="button"], button` and extract emails from `data-identifier`, `data-email`, `aria-label`, or visible text.',
  'If Google AccountChooser lands on a bad-request page, recover by navigating to `https://accounts.google.com/AccountChooser` and retrying the account selection.',
  'For upload flows, do not rely on bare `input[type="file"]` immediately. First click the visible Audio Input, Upload, Add, or File control so the real file input is mounted.',
  'Before audio upload, prefer a cropped music-only clip with spoken commands removed. If the clip is large, re-encode to MP3 first.',
  'Suno generation can take a while to surface below `My Workspace`. If `custom_web_suno` already returned a `windowId` or tab, keep checking that same returned tab/window and the workspace area before declaring failure or starting a duplicate fallback flow.',
].join('\n');

const SUNO_SONG_FORM_GUIDANCE = [
  'Open `https://suno.com/create`.',
  'If the workflow needs lyrics, style, or title fields, switch Suno into `Advanced` mode first.',
  'If lyrics are provided, click the `Lyric` control so the lyrics-oriented form is visible before filling any fields.',
  'In lyric mode, treat the textarea whose placeholder mentions `Write some lyrics` or `leave blank for instrumental` as the canonical lyrics field.',
  'When lyrics are provided by the user or prepared earlier in the workflow, treat them as the source text to preserve. Keep the lyrics substantially intact unless the user explicitly asked for a rewrite, shortening, or a different lyrical treatment.',
  'When lyrics are present, use the prompt and style fields to guide arrangement, genre, instrumentation, and mood around those lyrics rather than replacing the lyrical content.',
  'Treat the other visible descriptive textarea in `Advanced` mode as the style/direction field, and the input with placeholder `Song Title (Optional)` as the title field.',
  'If the workflow has no lyrics, use the main visible prompt textarea for the concept and mood description instead.',
  'If instrumental mode is requested, click a `button` or `[role="button"]` whose visible text is exactly `instrumental`.',
  'After filling fields, verify the visible values actually stuck before submitting. If the form rerendered and lost the text, refill it instead of pressing submit.',
  'Submit by preferring the real bottom `Create` button whose `aria-label` mentions `Create song`. Exclude workspace-management controls such as `Create New Workspace` and helper controls such as `Generate random song description`.',
  'If the submit button exists but stays disabled, wait and retry instead of refreshing immediately.',
].join('\n');

const SUNO_AUDIO_UPLOAD_GUIDANCE = [
  'Start on `https://suno.com/create` and clear login or consent blockers first.',
  'Click a visible upload trigger before attaching the file. Search `button`, `[role="button"]`, `label`, `[data-testid]`, and `[aria-label]` for text containing `audio`, `upload`, `input`, `add`, `file`, or `local`.',
  'Then search for file inputs in this order: `input[data-aglit-suno-upload="1"]`, `input[type="file"][accept*="audio" i]`, `input[type="file"][accept*="video" i]`, `input[type="file"][name*="audio" i]`, `input[type="file"][data-testid*="upload" i]`, then `input[type="file"]`.',
  'If the first file-select attempt is blocked by navigation or permissions, re-navigate the current Suno page in the same background tab and retry the same selector order.',
  'After attaching the file, verify that at least one matching file input now has `files.length > 0` before continuing.',
  'Only use a JS or DataTransfer fallback if a real file input exists and the file is small enough for that path to be safe. Prefer native file selection first.',
  'Once the file is attached, use the standard create or generate submit-button search and wait for a new `/song/<id>` link to appear on the page.',
].join('\n');

const SUNO_LIBRARY_GUIDANCE = [
  'Open `https://suno.com/library`.',
  'Treat anchors matching `a[href*="/song/"]` and `a[href*="/tracks/"]` as the canonical song cards.',
  'Use anchor text as the title first. If empty, walk up to the closest `article`, `[data-testid]`, or card-like container and read `h1`, `h2`, `h3`, or `[class*="title" i]`.',
  'For cover art, inspect `img` inside the closest song card container.',
].join('\n');

const buildWebsiteActionDescription = (spec: BasicWebsiteSeedSpec, action: string): string => {
  switch (action) {
    case 'open':
      return `Open ${spec.name}`;
    case 'search':
      return `Search ${spec.name}`;
    case 'ask':
      return `Send prompt in ${spec.name}`;
    case 'send_chat':
      return `Send chat message in ${spec.name}`;
    case 'generate_image':
      return `Generate image in ${spec.name}`;
    case 'attach_image':
      return `Attach image in ${spec.name}`;
    case 'upload_image':
      return `Upload image in ${spec.name}`;
    case 'submit_prompt':
      return `Submit prompt in ${spec.name}`;
    case 'check_result':
      return `Check latest result in ${spec.name}`;
    case 'check_login':
      return `Check login state in ${spec.name}`;
    case 'search_conversations':
      return `Search conversations in ${spec.name}`;
    case 'new_chat':
      return `Start new chat in ${spec.name}`;
    case 'open_settings':
      return `Open ${spec.name} settings`;
    case 'google_login_assist':
      return `Assist Google login for ${spec.name}`;
    case 'login':
      return `Run ${spec.name} login flow`;
    case 'download':
      return `Trigger ${spec.name} download flow`;
    case 'download_audio':
      return `Download audio from ${spec.name}`;
    case 'check_status':
      return `Check ${spec.name} status`;
    case 'cdp_click_demo':
      return `Run ${spec.name} click demo`;
    case 'latest_news':
      return `Open latest news on ${spec.name}`;
    case 'search_logs':
      return `Search logs in ${spec.name}`;
    case 'find_food':
      return `Find food on ${spec.name}`;
    case 'get_restaurant_details':
      return `Get restaurant details from ${spec.name}`;
    case 'make_cart':
      return `Make setup-only cart on ${spec.name}`;
    case 'imagine':
      return `Create image in ${spec.name}`;
    case 'compose':
      return `Compose draft in ${spec.name}`;
    case 'switch_account':
      return `Switch account in ${spec.name}`;
    case 'create_event':
      return `Create event in ${spec.name}`;
    case 'open_gmail':
      return 'Open Gmail from Google';
    case 'open_calendar':
      return 'Open Calendar from Google';
    case 'open_sheet':
      return 'Open Google Sheet URL';
    case 'open_gemini':
      return 'Open Gemini panel in Google Sheets';
    case 'ask_gemini':
      return 'Ask Gemini in Google Sheets';
    case 'format_sheet':
      return 'Format sheet through Gemini';
    case 'analyze_sheet':
      return 'Analyze sheet through Gemini';
    case 'modify_sheet':
      return 'Modify sheet through Gemini';
    case 'play':
      return `Play content on ${spec.name}`;
    case 'play_on_tv':
      return `Play on TV from ${spec.name}`;
    case 'play_episode_on_tv':
      return `Play episode on TV from ${spec.name}`;
    case 'always_play':
      return `Enable always-play on ${spec.name}`;
    case 'stop_always_play':
      return `Disable always-play on ${spec.name}`;
    case 'discover':
      return `Discover ${spec.name} app on device`;
    case 'launch':
      return `Launch ${spec.name} app on device`;
    case 'macro':
      return `Run ${spec.name} macro flow`;
    case 'generate_song':
      return `Generate song in ${spec.name}`;
    case 'generate_from_audio':
      return `Generate song from audio in ${spec.name}`;
    case 'extend_song':
      return `Extend song in ${spec.name}`;
    case 'remix_song':
      return `Remix song in ${spec.name}`;
    case 'edit_song':
      return `Edit song in ${spec.name}`;
    case 'list_songs':
      return `List songs in ${spec.name}`;
    case 'play_song':
      return `Play song in ${spec.name}`;
    case 'new_project':
      return `Create project in ${spec.name}`;
    case 'deploy':
      return `Deploy project via ${spec.name}`;
    case 'open_link':
      return `Open project link from ${spec.name}`;
    case 'view_cart':
      return 'Open Amazon cart';
    case 'track_orders':
      return 'Track Amazon orders';
    case 'view_deals':
      return 'Open Amazon deals';
    case 'view_lists':
      return 'Open Amazon lists';
    case 'get_transcription':
      return 'Extract YouTube transcription';
    default: {
      if (action.startsWith('view_')) {
        return `View ${formatActionLabel(action.slice('view_'.length))} in ${spec.name}`;
      }
      if (action.startsWith('open_')) {
        return `Open ${formatActionLabel(action.slice('open_'.length))} in ${spec.name}`;
      }
      if (action.startsWith('search_')) {
        return `Search ${formatActionLabel(action.slice('search_'.length))} in ${spec.name}`;
      }
      if (action.startsWith('get_')) {
        return `Get ${formatActionLabel(action.slice('get_'.length))} in ${spec.name}`;
      }
      return `${formatActionLabel(action)} in ${spec.name}`;
    }
  }
};

const buildWebsiteActionContent = (spec: BasicWebsiteSeedSpec, action: string): string => {
  const baseUrl = toBaseUrl(spec.website);
  const actionUrl = spec.actionUrls?.[action];
  if (action === 'open') {
    return withReturnDataFormat(
      `Use p1_browser action="navigate" to ${baseUrl}. Reuse existing windowId when available, wait for the page shell to stabilize, and return windowId/appId plus capture metadata.`,
      OPEN_RETURN_FORMAT
    );
  }

  if (action === 'search') {
    if (actionUrl) {
      return withReturnDataFormat(
        `Use direct query routing: navigate to ${actionUrl} after inserting the URL-encoded query value, then return top results with URLs.

Search query templates:
- Broad: "<query>"
- Scoped: "<query> <category|brand|location>"
- Exact phrase: "\\"<exact phrase>\\""`,
        SEARCH_RESULTS_RETURN_FORMAT
      );
    }
    return withReturnDataFormat(
      `Keep the same tab, submit query text through the site's search UI (prefer p1_browser action="execute_javascript"), and return top results with URLs.

Search query templates:
- Broad: "<query>"
- Scoped: "<query> <category|brand|location>"
- Exact phrase: "\\"<exact phrase>\\""`,
      SEARCH_RESULTS_RETURN_FORMAT
    );
  }

  if (action === 'login' || action === 'google_login_assist') {
    return `Open the sign-in surface, submit credentials only when provided, hand off to user for MFA/captcha, then confirm authenticated return page.`;
  }

  if (action === 'check_login') {
    return 'Check login/auth state only in the active tab and return loggedOut/loginReason/ready without running generation actions.';
  }

  if (action === 'upload_image') {
    return 'Upload the provided image only, verify attachment evidence is visible, and stop before submitting any prompt.';
  }

  if (action === 'submit_prompt') {
    return 'Stay on the current provider tab. Focus the composer by clicking the first matching editable target: `rich-textarea textarea`, `textarea`, `div[contenteditable="true"][aria-label*="prompt" i]`, `div[contenteditable="true"].ql-editor`, or `[contenteditable="true"][role="textbox"]`. Type once and verify the text stuck before submitting. Submit only with a real enabled control whose text or `aria-label` contains `send`, `run`, `submit`, or `create` and does not contain `stop`, `generating`, or `loading`. If the page is already generating, do not click the blue square / stop control; switch to `check_result`.';
  }

  if (action === 'check_result') {
    return 'Inspect only the latest generation/response state in the same tab. Return `ready=true` only when a final artifact is actually ready: a stable image/video/audio URL, a finished result card, or a visible download/export control. If a visible enabled control says `stop`, `stop generating`, or the page still says `generating`/`loading`, return `inProgress=true` and do not resubmit. Never click stop while checking status.';
  }

  if (action === 'download' || action === 'download_audio') {
    return 'Use the download flow in the same finished result tab. Trigger a visible `Download`, `Export`, `Save`, or overflow-menu download control first. If a direct media URL is available, call p1_browser action="download_file" and poll p1_browser action="check_download_progress" until completed. For audio pages, if no direct URL is visible yet, click play once and poll `audio.currentSrc`, `audio.src`, or `audio source.src` before downloading.';
  }

  if (action === 'generate_image' || action === 'imagine') {
    return `Stay in one provider tab, submit one generation prompt, and keep checking that same tab until the final image is ready. Prefer the granular recovery path when available: check_login -> upload_image -> submit_prompt -> check_result (repeat check_result until ready). Do not click stop/generating controls during recovery. Only treat the run as complete when a real image artifact or download control is present, then download it if requested.`;
  }

  if (action === 'generate_video') {
    return `Stay in one provider tab, submit one video-generation prompt, and keep checking that same tab until the final video is ready. Prefer the granular recovery path when available: check_login -> upload_image (when needed) -> submit_prompt -> check_result (repeat check_result until ready). Do not click stop/generating controls during recovery. Only treat the run as complete when a real video artifact or download control is present, then download it if requested.`;
  }

  if (action === 'generate_audio') {
    return `Stay in one provider tab, submit one audio-generation prompt, and keep checking that same tab until the final audio is ready. Prefer the granular recovery path when available: check_login -> upload_image/upload_audio when needed -> submit_prompt -> check_result (repeat check_result until ready). Do not click stop/generating controls during recovery. Only treat the run as complete when a real audio artifact or download/export control is present, then download it if requested.`;
  }

  if (action === 'attach_image') {
    return 'Upload the provided image in the active composer, verify attachment is visible, then continue the requested prompt/action.';
  }

  if (action === 'search_conversations' || action === 'new_chat') {
    if (action === 'search_conversations') {
      return withReturnDataFormat(
        `Operate on the conversation sidebar once per step and avoid tab churn.

Search text templates:
- Topic match: "<topic or project name>"
- Exact phrase recall: "\\"<exact prior phrase>\\""
- Time-scoped recall: "<topic> yesterday|last week|<month>"`,
        CONVERSATION_RESULTS_RETURN_FORMAT
      );
    }
    return 'Operate on the conversation sidebar once per step: create a new chat, verify empty composer, then continue without tab churn.';
  }

  if (action === 'open_settings') {
    return 'Open account/settings from the profile menu and confirm the requested settings section is visible.';
  }

  if (action === 'ask' || action === 'send_chat') {
    return 'Send prompt/message through the primary composer, wait for assistant response completion, and return the latest assistant text.';
  }

  if (action === 'check_status') {
    return 'Run lightweight status/readiness checks in the current tab and report whether composer/tools are ready.';
  }

  if (action === 'cdp_click_demo') {
    return 'Run the click-demo path with browser JS selectors and return selector + click result diagnostics.';
  }

  if (action === 'latest_news') {
    if (actionUrl) {
      return withReturnDataFormat(
        `Navigate directly to ${actionUrl}, then return top visible headlines with links and timestamps.`,
        NEWS_RETURN_FORMAT
      );
    }
    return withReturnDataFormat(
      'Open the latest/top stories section and return the visible headline links and timestamps.',
      NEWS_RETURN_FORMAT
    );
  }

  if (action === 'get_transcription') {
    return withReturnDataFormat(
      'Resolve target video (url/id/query), open transcript/captions path, extract caption text entries, and return transcript plus file path when long.',
      TRANSCRIPTION_RETURN_FORMAT
    );
  }

  if (action === 'play' || action === 'play_song') {
    return 'Open the requested result, start playback once, and confirm player state/title.';
  }

  if (action === 'play_on_tv' || action === 'play_episode_on_tv') {
    return 'Open title/episode, invoke play-on-TV control, and report pairing/playback state.';
  }

  if (action === 'always_play' || action === 'stop_always_play') {
    return 'Toggle autoplay behavior in-place and confirm state change from player controls/settings.';
  }

  if (action === 'discover' || action === 'launch' || action === 'macro') {
    return 'Follow Smart TV automation flow: discover target app/device, launch it, and run the requested playback macro sequence.';
  }

  if (action === 'find_food') {
    return withReturnDataFormat(
      'Set delivery location if required, submit cuisine/query search, and return top matching stores/items.',
      FOOD_RESULTS_RETURN_FORMAT
    );
  }

  if (action === 'get_restaurant_details') {
    return withReturnDataFormat(
      'Open the requested restaurant page, collect ratings/review context/top dishes, and return concise restaurant details.',
      `{
  "restaurant": {
    "title": "<restaurant name>",
    "url": "<restaurant url>",
    "rating": "<rating>",
    "reviewCount": "<review count>",
    "price": "<price range>",
    "topDishes": ["<dish>"],
    "reviewSnippets": ["<short review excerpt>"]
  }
}`
    );
  }

  if (action === 'make_cart') {
    return withReturnDataFormat(
      'Open the best matching DoorDash restaurant, but do not place an order. Return a checklist-only cart suggestion and top dishes when sign-in is unavailable.',
      `{
  "restaurant": {
    "title": "<restaurant name>",
    "url": "<restaurant url>"
  },
  "loginState": "signed_in | signed_out | unknown",
  "mode": "checklist_only | top_dishes_only",
  "cartChecklist": [
    {
      "name": "<item name>",
      "selected": false,
      "source": "suggested | top_dish | menu"
    }
  ],
  "topDishes": ["<dish>"],
  "note": "<confirmation that nothing was ordered>"
}`
    );
  }

  if (action === 'compose') {
    return 'Open compose UI, fill requested fields, and leave draft ready unless explicit send is requested.';
  }

  if (action === 'switch_account') {
    return 'Open account switcher/chooser, select requested account context, and confirm page reloads under the selected account.';
  }

  if (action === 'create_event') {
    return 'Create event with provided date/time/title/details, save once, and return event confirmation metadata.';
  }

  if (action === 'generate_song' || action === 'generate_from_audio' || action === 'extend_song') {
    return 'Submit the generation job once in the current tab, then stay on that same tab and watch for a genuinely new result card or song page. Capture the pre-submit song IDs first when possible so you can distinguish the new result from older library items. If generation is still running, use status checks instead of resubmitting. Return generated track metadata only after the new song is clearly finished and ready for playback/download.';
  }

  if (action === 'remix_song' || action === 'edit_song') {
    return 'Open target track, apply remix/edit settings, run generation, and return new output metadata.';
  }

  if (action === 'list_songs') {
    return 'Open song library/history and return visible tracks with IDs/links.';
  }

  if (action === 'new_project' || action === 'deploy') {
    return 'Open project creation/deploy flow, submit requested config once, and return resulting project/deploy URL.';
  }

  if (action === 'open_link') {
    return 'Open provided project/deployment URL and validate the destination page state.';
  }

  if (action === 'search_logs') {
    return withReturnDataFormat(
      `Search logs using in-product query syntax and return top matching entries (timestamp + source + excerpt).

Search query templates:
- Error focus: "status:error <service>"
- ID focus: "trace_id:<id> OR request_id:<id>"
- Time bounded: "<query> @last_15m|@last_1h"`,
      LOG_RESULTS_RETURN_FORMAT
    );
  }

  if (action === 'search_issues') {
    if (actionUrl) {
      return withReturnDataFormat(
        `Navigate to ${actionUrl} with the URL-encoded query value, then return key fields (id, title, status, assignee) for matching issues/tickets.

Search query templates:
- Assignee/status: "assignee:me status:todo"
- Text + project: "<keyword> project:<name>"
- Priority focus: "priority:high <keyword>"`,
        ISSUE_RESULTS_RETURN_FORMAT
      );
    }
    return withReturnDataFormat(
      `Search issues/tickets in the open workspace and return key fields (id, title, status, assignee).

Search query templates:
- Assignee/status: "assignee:me status:todo"
- Text + project: "<keyword> project:<name>"
- Priority focus: "priority:high <keyword>"`,
      ISSUE_RESULTS_RETURN_FORMAT
    );
  }

  if (action === 'search_events') {
    return withReturnDataFormat(
      `Search calendar events in the requested date window and return title, time, and attendees when visible.

Search query templates:
- Title/owner: "<meeting name> <person>"
- Date scoped: "<topic> this week|next week"
- Location scoped: "<topic> room|location"`,
      EVENTS_RETURN_FORMAT
    );
  }

  if (action === 'search_messages') {
    return withReturnDataFormat(
      `Search message/email history and return sender, subject/thread title, and timestamp.

Search query templates:
- Sender filter: "from:<email> <topic>"
- Subject filter: "subject:<phrase>"
- Date filter: "<topic> newer_than:7d"`,
      MESSAGE_RESULTS_RETURN_FORMAT
    );
  }

  if (action.startsWith('search_')) {
    const isNewsSearch = action === 'search_news';
    const returnFormat = isNewsSearch ? NEWS_RETURN_FORMAT : SEARCH_RESULTS_RETURN_FORMAT;
    const resultDescription = isNewsSearch ? 'matching news headlines' : 'matching results';
    if (actionUrl) {
      return withReturnDataFormat(
        `Use direct query routing: navigate to ${actionUrl} after inserting the URL-encoded query value, then return ${resultDescription}.

Search query templates:
- Plain term: "<query>"
- Attribute scoped: "<attribute>:<value> <query>"
- Exact phrase: "\\"<exact phrase>\\""`,
        returnFormat
      );
    }
    return withReturnDataFormat(
      `Use the in-page search/filter flow for ${formatActionLabel(action.slice('search_'.length)).toLowerCase()} and return ${resultDescription}.

Search query templates:
- Plain term: "<query>"
- Attribute scoped: "<attribute>:<value> <query>"
- Exact phrase: "\\"<exact phrase>\\""`,
      returnFormat
    );
  }

  if (actionUrl) {
    return withReturnDataFormat(
      `Navigate to ${actionUrl} in the existing tab, confirm the section has loaded, and return key visible rows/cards for the requested workflow.`,
      SECTION_ROWS_RETURN_FORMAT
    );
  }

  if (action.startsWith('view_')) {
    return withReturnDataFormat(
      `Open the ${formatActionLabel(action.slice('view_'.length)).toLowerCase()} section and return the visible entities needed for the task.`,
      SECTION_ROWS_RETURN_FORMAT
    );
  }

  if (action.startsWith('open_')) {
    return `Open ${formatActionLabel(action.slice('open_'.length)).toLowerCase()} within ${spec.name} and confirm the target page/context is active.`;
  }

  if (action.startsWith('get_')) {
    return withReturnDataFormat(
      `Retrieve ${formatActionLabel(action.slice('get_'.length)).toLowerCase()} using the site's read/query UI and return structured results.`,
      SECTION_ROWS_RETURN_FORMAT
    );
  }

  return withReturnDataFormat(
    `Run the ${action} workflow in ${spec.name} using p1_browser navigation + execute_javascript (and p1_desktop view only when needed for verification).`,
    SECTION_ROWS_RETURN_FORMAT
  );
};

const createBasicWebsiteSeedSkill = (spec: BasicWebsiteSeedSpec): SeedSkillPreset => {
  const slug = spec.id.replace(/^seed_custom_web_/, '');
  const normalizedTags = Array.from(new Set([slug, ...(spec.tags || [])]));
  return {
    id: spec.id,
    name: spec.name,
    description: `${spec.name} website actions.`,
    kind: 'website',
    website: spec.website,
    tags: normalizedTags,
    content: `${spec.name} workflow recipe.

Execution style: keep one active browser tab/window, prefer p1_browser action="execute_javascript" over desktop clicks, and only use p1_desktop action="view" for visual confirmation when DOM queries are insufficient.

Download handling (when applicable): trigger download in-page, then track completion with p1_browser action="download_file" + action="check_download_progress" and return saved file paths.`,
    actions: spec.actions.map(action => {
      const actionTokens = splitActionTokens(action);
      const actionTags = Array.from(new Set([slug, ...actionTokens, 'website']));
      return {
        id: `action_${action}`,
        name: action,
        description: buildWebsiteActionDescription(spec, action),
        content: buildWebsiteActionContent(spec, action),
        tags: actionTags,
      };
    }),
  };
};

const YELP_SKILL_PRESET: SeedSkillPreset = {
  id: 'seed_custom_web_yelp',
  name: 'Yelp',
  description:
    'Direct UI runbook for Yelp actions including restaurant search, result validation, and dish/review extraction.',
  kind: 'website',
  website: 'yelp.com',
  tags: ['yelp', 'reviews', 'food', 'restaurants', 'local-search'],
  content: [
    'Prefer `custom_web_yelp` first. Use this skill when browser recovery or manual page inspection is needed to continue a Yelp search without drifting to the wrong tab or the wrong restaurant.',
    'Keep using the same Yelp tab once a result list or restaurant detail page is opened. Do not scrape some other active tab in the same browser window.',
    'Never accept a restaurant as the result unless the visible page title, URL slug, and heading all plausibly match the intended place.',
    'When handing a restaurant choice to DoorDash, carry forward the exact restaurant title, URL, and strongest dish names from Yelp so the next step stays grounded.',
  ].join('\n\n'),
  actions: [
    {
      id: 'action_open',
      name: 'open',
      description: 'Open or recover a usable Yelp tab',
      content: [
        'Navigate to `https://www.yelp.com` or reuse the current Yelp tab if it is already on a search or restaurant page.',
        'Stay in the existing Yelp tab when it already contains the intended search or restaurant context.',
        'Do not jump to a generic home page if the current page is already useful.',
      ].join('\n'),
      tags: ['yelp', 'open', 'navigation'],
    },
    {
      id: 'action_find_food',
      name: 'find_food',
      description: 'Search Yelp for strong restaurant candidates',
      content: [
        'Search for the requested cuisine, dish, or restaurant in Yelp and keep the search constrained to the intended city or neighborhood when that context is available.',
        'For explicit "near me" or "nearby" requests, use available browser access to inspect the current Yelp/browser state first and infer the likely area before asking the user for manual location.',
        'Then try Yelp first without forcing a location override so the existing browser/Yelp location context can resolve the area. Only ask the user for city/state/ZIP if Yelp fails to produce a usable nearby area or is clearly anchored to the wrong region.',
        'Return only results whose visible heading and URL slug plausibly match the query. Skip obviously wrong or low-signal results.',
        'Prefer results with strong review count, high rating, and clear dish evidence over random nearby listings.',
        'Return concise ranked candidates with enough dish context that DoorDash can reuse them later.',
      ].join('\n'),
      tags: ['yelp', 'search', 'restaurants', 'ranking'],
    },
    {
      id: 'action_get_restaurant_details',
      name: 'get_restaurant_details',
      description: 'Open one Yelp restaurant and extract grounded review context',
      content: [
        'Open the exact Yelp restaurant page and verify the visible heading still matches the intended place before extracting anything.',
        'Extract review-backed top dishes, price/rating context, and short review snippets.',
        'If the page does not clearly match the intended restaurant, stop and report the mismatch instead of pretending the wrong page is usable.',
        'Return dish names that are concrete enough to seed a later DoorDash checklist or cart suggestion.',
      ].join('\n'),
      tags: ['yelp', 'restaurant-details', 'reviews', 'dishes'],
    },
  ],
};

const DOORDASH_SKILL_PRESET: SeedSkillPreset = {
  id: 'seed_custom_web_doordash',
  name: 'DoorDash',
  description:
    'Direct UI runbook for DoorDash actions including restaurant matching, checklist/cart preparation, and honest add-to-cart verification.',
  kind: 'website',
  website: 'doordash.com',
  tags: ['doordash', 'delivery', 'food', 'cart', 'restaurant'],
  content: [
    'Prefer `custom_web_doordash` first. Use this skill when browser recovery or manual verification is needed to keep DoorDash pinned to the correct restaurant tab.',
    'Keep using the same DoorDash restaurant tab once a store page is opened. Do not scrape whichever tab is merely active in that browser window.',
    'Never claim an item was added to cart unless the returned data or visible cart evidence shows a real item addition. A checklist-only result is not the same as add-to-cart success.',
    'If DoorDash is signed out, blocked, or cannot confidently add anything, return an honest checklist-only result and keep the task incomplete instead of inventing cart success.',
  ].join('\n\n'),
  actions: [
    {
      id: 'action_open',
      name: 'open',
      description: 'Open or recover a usable DoorDash tab',
      content: [
        'Navigate to `https://www.doordash.com` or reuse the current DoorDash tab if it is already on a restaurant/search page.',
        'If DoorDash asks for location setup, complete only the minimum non-ordering setup needed to browse restaurants.',
        'Do not click checkout, place order, or payment confirmation flows.',
      ].join('\n'),
      tags: ['doordash', 'open', 'navigation'],
    },
    {
      id: 'action_find_food',
      name: 'find_food',
      description: 'Search DoorDash for matching stores',
      content: [
        'Search DoorDash for the intended cuisine, dish, or restaurant and keep the search anchored to the current delivery region.',
        'Validate that the resulting store heading and store URL plausibly match the intended restaurant before returning it.',
        'If the strongest visible result is clearly the wrong city or wrong store, report the mismatch instead of promoting it.',
      ].join('\n'),
      tags: ['doordash', 'search', 'stores'],
    },
    {
      id: 'action_make_cart',
      name: 'make_cart',
      description: 'Prepare a DoorDash checklist/cart suggestion without ordering',
      content: [
        'Open the exact intended restaurant page and verify the visible restaurant heading still matches the requested place before reading menu items or clicking add controls.',
        'If Yelp already supplied the intended restaurant and dishes, use that information to stay pinned to the matching DoorDash store rather than improvising from generic menu text.',
        'Attempt item adds only when sign-in is clearly available and the menu page is confidently correct.',
        'Treat `mode=cart_created` plus a non-empty `itemsAdded` list as the only valid evidence that something was really added.',
        'If `itemsAdded` is empty, or the page/store is mismatched, or sign-in is missing, return checklist-only/top-dishes output and say that nothing was added.',
        'Never claim checkout/cart success from a screenshot alone; require returned item evidence or visible cart state that names the actual dish.',
      ].join('\n'),
      tags: ['doordash', 'cart', 'checklist', 'verification'],
    },
  ],
};

const UDIO_SKILL_PRESET: SeedSkillPreset = {
  id: 'seed_custom_web_udio',
  name: 'Udio',
  description:
    'Direct browser runbook for Udio music generation, audio-to-song fallback, login recovery, playback, and download verification.',
  kind: 'website',
  website: 'udio.com',
  tags: ['udio', 'music', 'audio', 'songwriting', 'fallback'],
  content: [
    'Use this as the first browser-skill fallback when Suno is blocked, signed out, out of credits, or only produces weak results.',
    'Stay in one Udio tab once the create or library surface is usable. Do not restart in a new tab unless the current page is clearly broken.',
    'If Udio is signed out, complete the standard in-site sign-in flow in that same tab before generation or download work. Do not mark the site as ready just because the landing page loaded.',
    'Do not claim success unless Udio produced a clearly new, playable, downloadable track for the requested concept.',
  ].join('\n\n'),
  actions: [
    {
      id: 'action_open',
      name: 'open',
      description: 'Open or recover a usable Udio tab',
      content: [
        'Navigate to `https://www.udio.com` or reuse the current Udio tab if it is already on a create, library, or song page.',
        'If a sign-in gate or onboarding wall is visible, complete only the normal sign-in flow or dismiss obvious consent UI. Do not accept upgrade prompts silently.',
        'Keep the returned tab/window ids so later checks stay pinned to the same Udio tab.',
      ].join('\n'),
      tags: ['udio', 'open', 'navigation'],
    },
    {
      id: 'action_generate_song',
      name: 'generate_song',
      description: 'Create a new Udio song from a concept prompt',
      content: [
        'Open the Udio create flow and find the main prompt or lyrics/composition field before typing.',
        'Enter the concept once, verify the text stayed in the field, then submit using the first enabled generate/create control.',
        'Capture the visible set of song/result cards before submitting so you can distinguish the new result from older tracks already on the page.',
        'Treat success as a genuinely new track card or song page that matches the requested concept closely and exposes play or download controls.',
        'If Udio surfaces a quota, credit, or login blocker, report that exact blocker and continue to the next fallback provider instead of stopping the music slice early.',
      ].join('\n'),
      tags: ['udio', 'generate', 'song'],
    },
    {
      id: 'action_generate_from_audio',
      name: 'generate_from_audio',
      description: 'Upload audio to Udio and create a song from it',
      content: [
        'Click the visible audio upload or attach control before searching for file inputs.',
        'Prefer a real file input and verify the selected file actually attached before submitting.',
        'After upload, submit the create flow once and wait for a genuinely new result instead of accepting a stale library card.',
        'If the upload fails, disappears, or never produces a new playable track, return an honest incomplete result and move to the next fallback provider.',
      ].join('\n'),
      tags: ['udio', 'audio-upload', 'song'],
    },
    {
      id: 'action_search_songs',
      name: 'search_songs',
      description: 'Search visible Udio songs or library items',
      content: [
        'Use the visible library/search UI when available and prefer exact or near-exact title matches first.',
        'Filter visible library songs by case-insensitive substring match against the requested title, concept, or URL fragment.',
        'Return only visible song cards or rows whose title clearly matches the query. If no result is visible, say so instead of inventing one.',
      ].join('\n'),
      tags: ['udio', 'library', 'search'],
    },
    {
      id: 'action_play_song',
      name: 'play_song',
      description: 'Play a Udio track and verify playback controls exist',
      content: [
        'Open the exact song page or card for the target track.',
        'Click the first enabled play control and verify playback UI changed or an audio element/source became available.',
      ].join('\n'),
      tags: ['udio', 'playback'],
    },
    {
      id: 'action_download_audio',
      name: 'download_audio',
      description: 'Download finalized audio from Udio',
      content: [
        'Open the exact song page or menu for the intended track and look for a visible download/export control.',
        'Do not treat thumbnails or waveform previews as downloadable proof. Require a real downloaded file or direct finalized media URL.',
        'Return the downloaded file path and final song title when successful.',
      ].join('\n'),
      tags: ['udio', 'download', 'audio'],
    },
    {
      id: 'action_google_login_assist',
      name: 'google_login_assist',
      description: 'Complete Udio sign-in with Google in the current tab',
      content: [
        'Click the visible sign-in/login control, then choose the Google provider option in the same tab.',
        'If Google account chooser appears, select the best visible account or the user-requested email.',
        'If the page still shows login controls after the chooser step, return needs-user-action instead of pretending login succeeded.',
      ].join('\n'),
      tags: ['udio', 'login', 'google'],
    },
  ],
};

const TADAI_SKILL_PRESET: SeedSkillPreset = {
  id: 'seed_custom_web_tadai',
  name: 'Tad AI',
  description:
    'Direct browser runbook for Tad AI music generation, audio upload fallback, login recovery, playback, and download verification.',
  kind: 'website',
  website: 'tad.ai',
  tags: ['tad-ai', 'tad', 'music', 'audio', 'fallback'],
  content: [
    'Use this as the second browser-skill fallback when Suno and Udio cannot produce enough finalized tracks.',
    'Stay in one Tad AI tab once the create or library surface is usable. Do not bounce between tabs for one generation request.',
    'If Tad AI is signed out, complete the standard in-site sign-in flow in that same tab before generation or download work.',
    'Do not claim success unless Tad AI produced a clearly new, playable, downloadable track for the requested concept.',
  ].join('\n\n'),
  actions: [
    {
      id: 'action_open',
      name: 'open',
      description: 'Open or recover a usable Tad AI tab',
      content: [
        'Navigate to `https://tad.ai` or reuse the current Tad AI tab if it is already on a create, library, or song/result page.',
        'If the page presents login or consent UI, clear only the normal login/consent blockers and keep the same tab alive for the rest of the flow.',
      ].join('\n'),
      tags: ['tad-ai', 'open', 'navigation'],
    },
    {
      id: 'action_generate_song',
      name: 'generate_song',
      description: 'Create a new Tad AI song from a concept prompt',
      content: [
        'Open the create/generate flow and find the main prompt or song-description field before typing.',
        'Enter the concept once, verify the value stuck, then submit using the first enabled generate/create control.',
        'Capture visible result cards before submit so you can distinguish the new track from older results.',
        'Treat success as a genuinely new playable/downloadable track tied to the requested concept.',
        'If Tad AI surfaces quota, login, or unavailable-state blockers, report that explicitly instead of claiming a partial success.',
      ].join('\n'),
      tags: ['tad-ai', 'generate', 'song'],
    },
    {
      id: 'action_generate_from_audio',
      name: 'generate_from_audio',
      description: 'Upload audio to Tad AI and create a song from it',
      content: [
        'Click the visible upload or audio-input control before looking for file inputs.',
        'Verify the selected file stayed attached before submitting.',
        'After submit, wait for a genuinely new result rather than accepting an older visible song card.',
        'If the upload or generation never resolves to a real playable/downloadable track, return an honest incomplete result.',
      ].join('\n'),
      tags: ['tad-ai', 'audio-upload', 'song'],
    },
    {
      id: 'action_search_songs',
      name: 'search_songs',
      description: 'Search visible Tad AI songs or library items',
      content: [
        'Use the visible search or library UI when available and prefer exact or near-exact title matches.',
        'Filter visible library songs by case-insensitive substring match against the requested title, concept, or URL fragment.',
        'Return only visible matching songs. If none are visible, say that clearly.',
      ].join('\n'),
      tags: ['tad-ai', 'library', 'search'],
    },
    {
      id: 'action_play_song',
      name: 'play_song',
      description: 'Play a Tad AI track and verify playback controls exist',
      content: [
        'Open the exact track page or result card.',
        'Click the first enabled play control and verify playback UI changes or an audio source appears.',
      ].join('\n'),
      tags: ['tad-ai', 'playback'],
    },
    {
      id: 'action_download_audio',
      name: 'download_audio',
      description: 'Download finalized audio from Tad AI',
      content: [
        'Open the target track and use the visible download/export control when present.',
        'Do not accept preview-only UI as success. Require a real downloaded file path or direct finalized media URL.',
      ].join('\n'),
      tags: ['tad-ai', 'download', 'audio'],
    },
    {
      id: 'action_google_login_assist',
      name: 'google_login_assist',
      description: 'Complete Tad AI sign-in with Google in the current tab',
      content: [
        'Click the visible sign-in/login control, then choose the Google provider option in the same tab when available.',
        'If the page still shows login controls after the chooser step, return needs-user-action instead of pretending login succeeded.',
      ].join('\n'),
      tags: ['tad-ai', 'login', 'google'],
    },
  ],
};

const CORE_SEED_SKILL_PRESETS: readonly SeedSkillPreset[] = [
  {
    id: 'seed_custom_web_chatgpt',
    name: 'ChatGPT',
    description:
      'Direct UI runbook for ChatGPT actions including login, conversation search, new chat, prompting, image generation, image editing, and settings navigation.',
    kind: 'website',
    website: 'chatgpt.com',
    tags: [
      'chatgpt',
      'openai',
      'ai',
      'image',
      'image-editing',
      'editing',
      'login',
      'oauth',
      'conversations',
      'search',
    ],
    content: [
      'Prefer `custom_web_chatgpt` first only for explicitly ChatGPT-specific tasks. For generic image generation/editing, provider-native `imagegen` is the first choice when exposed by the provider; use this ChatGPT skill only as a fallback or recovery path.',
      CHATGPT_SHARED_GUIDANCE,
      'Prefer these page targets by action: `https://chatgpt.com/` for asking and image generation/editing, existing conversation URLs for follow-up work, and the ChatGPT sidebar or search UI for conversation lookup.',
      'If the current ChatGPT tab is already on the right conversation or workspace, continue there rather than opening a new tab.',
      'Granular recovery flow: `check_login` -> `upload_image` -> `submit_prompt` -> `check_result` (repeat `check_result` until `ready=true`).',
    ].join('\n\n'),
    actions: [
      {
        id: 'action_open',
        name: 'open',
        description: 'Open or recover a usable ChatGPT tab',
        content: [
          'Navigate to `https://chatgpt.com` or reuse the current ChatGPT tab if one is already open.',
          'If ChatGPT redirects to a specific conversation and that page still fits the task, keep it instead of forcing a new chat.',
          'Clear only obvious consent or cookie dialogs. Do not accept plan or upgrade prompts unless the user explicitly asked for that.',
          'If a sign-in gate is visible, hand off to `google_login_assist` or `list_google_accounts` instead of improvising.',
        ].join('\n'),
        tags: ['chatgpt', 'open', 'workspace'],
      },
      {
        id: 'action_check_login',
        name: 'check_login',
        description: 'Read ChatGPT login state without sending prompts',
        content: [
          'Stay on the current ChatGPT tab and inspect whether login controls are still visible.',
          'Return `loggedOut`, `loginReason`, and readiness fields only; do not send prompts or trigger uploads.',
        ].join('\n'),
        tags: ['chatgpt', 'login', 'status'],
      },
      {
        id: 'action_ask',
        name: 'ask',
        description: 'Send a text prompt in ChatGPT and wait for the assistant response',
        content: [
          CHATGPT_PROMPT_GUIDANCE,
          'After submission, wait for the assistant turn to finish and then capture the latest visible assistant text or result artifact.',
        ].join('\n'),
        tags: ['chatgpt', 'prompt', 'response', 'chat'],
      },
      {
        id: 'action_upload_image',
        name: 'upload_image',
        description: 'Upload an image in ChatGPT without submitting a prompt',
        content: [
          CHATGPT_IMAGE_UPLOAD_GUIDANCE,
          'Stop after attachment verification succeeds; do not submit any prompt in this action.',
        ].join('\n'),
        tags: ['chatgpt', 'upload', 'image', 'attachment'],
      },
      {
        id: 'action_submit_prompt',
        name: 'submit_prompt',
        description: 'Submit prompt text in ChatGPT without waiting for full render',
        content: [
          CHATGPT_PROMPT_GUIDANCE,
          'This action ends after submit confirmation; use `check_result` to poll completion separately.',
        ].join('\n'),
        tags: ['chatgpt', 'prompt', 'submit'],
      },
      {
        id: 'action_check_result',
        name: 'check_result',
        description: 'Check latest ChatGPT generation status and output readiness',
        content: [
          'Inspect the latest assistant turn and attached/generated image candidate.',
          'Return `ready` only when the final image/result is stable; if still rendering, return `inProgress=true`.',
        ].join('\n'),
        tags: ['chatgpt', 'result', 'status', 'polling'],
      },
      {
        id: 'action_generate_image',
        name: 'generate_image',
        description: 'Generate an image in ChatGPT from a prompt',
        content: [
          CHATGPT_PROMPT_GUIDANCE,
          'Prefer ChatGPT Images mode when visible before submitting the prompt.',
          'After submit, wait for the final generated image to appear. Ignore interim placeholders, progress text, or partial thumbnails.',
          'If `custom_web_chatgpt` already returned a `windowId` or tab, inspect that same returned tab/window while the image is still rendering instead of switching to a separate flow too early.',
          'Return the strongest final image URL or downloaded image artifact only after the image is clearly complete.',
        ].join('\n'),
        tags: ['chatgpt', 'image', 'generate', 'text-to-image', 'create'],
      },
      {
        id: 'action_edit_image',
        name: 'edit_image',
        description: 'Upload an image to ChatGPT and request an edited output',
        content: [
          'Use a fresh or clearly relevant ChatGPT conversation for the edit flow.',
          CHATGPT_IMAGE_UPLOAD_GUIDANCE,
          'After the image is attached, enter the edit prompt in the main composer. For cleanup or 3D-prep requests, be explicit about removing the background, isolating the subject, preserving the full body, and keeping the framing centered when applicable.',
          'Submit only after attachment verification succeeds.',
          'Edits can take a while. If `custom_web_chatgpt` already returned a `windowId` or tab, keep checking that same returned tab/window before assuming the edit failed.',
          'After submit, wait for the final edited image to appear and prefer a real downloaded file or final image URL over a thumbnail-only result.',
        ].join('\n'),
        tags: [
          'chatgpt',
          'edit_image',
          'image',
          'edit',
          'cleanup',
          'remove-background',
          'transparent-png',
          'isolate-subject',
          'upload',
          'download',
          '3d',
          'image-to-3d',
          'model-prep',
        ],
      },
      {
        id: 'action_search_conversations',
        name: 'search_conversations',
        description: 'Search ChatGPT conversations by title and optionally open the best match',
        content: [
          'Use the ChatGPT sidebar or search UI to find existing conversations before opening arbitrary chats.',
          'Treat conversation anchors or buttons in the sidebar as canonical results. Prefer exact or near-exact title matches first.',
          'If no matching conversation is visible, report that explicitly instead of fabricating a hit.',
          'If the task requires opening a result, open only the strongest matching conversation and verify the title after navigation.',
        ].join('\n'),
        tags: ['chatgpt', 'search', 'conversations', 'history'],
      },
      {
        id: 'action_new_chat',
        name: 'new_chat',
        description: 'Start a fresh ChatGPT conversation',
        content: [
          'From any ChatGPT page, click the visible `New chat` control in the sidebar or header.',
          'Verify the composer is empty or reset for a new conversation before sending any prompt.',
          'If the current page is already a clean new chat with an empty composer, reuse it instead of creating another one.',
        ].join('\n'),
        tags: ['chatgpt', 'new_chat', 'reset-context'],
      },
      {
        id: 'action_open_settings',
        name: 'open_settings',
        description: 'Open the ChatGPT settings UI',
        content: [
          'Open the ChatGPT profile menu or overflow menu from the current page.',
          'Click the first visible control whose text or `aria-label` contains `settings`.',
          'Stay inside settings and report the visible settings section instead of navigating away immediately.',
        ].join('\n'),
        tags: ['chatgpt', 'settings', 'preferences', 'account'],
      },
      {
        id: 'action_google_login_assist',
        name: 'google_login_assist',
        description: 'Drive ChatGPT sign-in through Google account selection',
        content: [
          'On the current ChatGPT page, click a visible `log in` / `login` / `sign in` control.',
          'Then click the first provider control whose combined text, `aria-label`, or `title` contains both `google` and one of `continue`, `sign in`, `log in`, or `login`.',
          'If the Google chooser opens, extract emails from `[data-identifier], [data-email], div[role="link"], a[role="link"], li[role="link"], div[role="button"], button` and auto-pick the first visible account unless the user named a different email.',
          'If the chooser is broken with a bad-request page, navigate to `https://accounts.google.com/AccountChooser` and retry.',
          'If ChatGPT still shows login controls after the chooser step, return `needs user action` instead of pretending login finished.',
        ].join('\n'),
        tags: ['chatgpt', 'google', 'oauth', 'login', 'signin', 'auth'],
      },
      {
        id: 'action_list_google_accounts',
        name: 'list_google_accounts',
        description:
          'Open Google AccountChooser and list visible account emails for ChatGPT sign-in',
        content: [
          'Navigate to `https://accounts.google.com/AccountChooser` with the ChatGPT return URL when available.',
          'Read visible account emails from `[data-identifier], [data-email], div[role="link"], a[role="link"], li[role="link"], div[role="button"], button`.',
          'If the chooser is broken with a bad-request page, reload plain `https://accounts.google.com/AccountChooser` and retry.',
          'Return the visible emails and whether manual user action is still required.',
        ].join('\n'),
        tags: ['chatgpt', 'google', 'oauth', 'accounts', 'login'],
      },
    ],
  },
  {
    id: 'seed_custom_web_suno',
    name: 'Suno',
    description:
      'Direct UI runbook for Suno actions including login, consent handling, audio upload, generation, library search, playback, and download.',
    kind: 'website',
    website: 'suno.com',
    tags: ['suno', 'music', 'audio', 'songwriting', 'web', 'login', 'google'],
    content: [
      'Prefer `custom_web_suno` first. Use this skill when button-by-button browser automation is needed to continue or recover after the custom tool path.',
      SUNO_SHARED_GUIDANCE,
      'Prefer these page targets by action: `https://suno.com/create` for generation and audio upload, `https://suno.com/library` for browsing or searching existing songs, and `https://suno.com/song/<id>` for play, edit, remix, extend, and download flows.',
      'If the current Suno tab is already on the right page, continue in that tab rather than opening a new one.',
    ].join('\n\n'),
    actions: [
      {
        id: 'action_open',
        name: 'open',
        description: 'Open or recover a usable Suno tab',
        content: [
          'Navigate to `https://suno.com` or reuse the current Suno tab if one is already open.',
          'If Suno redirects to a deeper page like `/create`, `/library`, or `/song/...`, keep that page if it matches the user intent.',
          'Clear only obvious consent, cookie, or TOS popups. Do not click upgrade or subscription prompts unless the user asked for that.',
          'If a sign-in gate is visible, complete the normal in-site sign-in flow in that same Suno tab before trying generation or download work.',
        ].join('\n'),
        tags: ['suno', 'open', 'navigation'],
      },
      {
        id: 'action_generate_song',
        name: 'generate_song',
        description: 'Create a new Suno song from prompt, lyrics, style, and title fields',
        content: [
          SUNO_SONG_FORM_GUIDANCE,
          'When converting an article into a song, first prepare the article-grounded lyrics or source text outside Suno, then paste those lyrics into the lyrics field and keep them substantially intact.',
          'If `custom_web_suno` already returned a `windowId` or tab, keep checking that same returned tab/window after submit; new songs often appear lower in `My Workspace` rather than in the first visible area.',
          'Do not accept an old workspace song as success just because a `/song/<id>` link is visible. Capture the pre-submit song IDs first, then require a genuinely new result or a returned song page whose title still matches the requested title closely.',
          'After submit, stay on the page and wait for either a new song card or a `/song/<id>` result page to appear.',
          'If the create button or surrounding UI says the account is out of songs/credits, stop and report that exact blocker instead of retrying blindly.',
        ].join('\n'),
        tags: ['suno', 'generate', 'song', 'lyrics'],
      },
      {
        id: 'action_generate_from_audio',
        name: 'generate_from_audio',
        description: 'Upload an audio clip to Suno and create a new song from it',
        content: [
          'Prepare the clip first: crop out spoken commands and long silence; convert to MP3 if the file is large.',
          SUNO_AUDIO_UPLOAD_GUIDANCE,
          'Capture the set of visible `/song/<id>` links before submit so you can distinguish the new result from older songs already on the page.',
          'If `custom_web_suno` already returned a `windowId` or tab, keep checking that same returned tab/window and scroll the `My Workspace` area before assuming the upload flow failed.',
          'If Suno never surfaces a new `/song/<id>` link after upload, or it only surfaces an older unrelated workspace song, treat that as an incomplete generation rather than silently succeeding.',
          'If Suno surfaces an out-of-credits or out-of-songs message, report that blocker clearly and pivot to the configured fallback provider instead of claiming success.',
        ].join('\n'),
        tags: ['suno', 'generate', 'audio-upload', 'humming', 'song'],
      },
      {
        id: 'action_extend_song',
        name: 'extend_song',
        description: 'Open a song page and run Suno Extend',
        content: [
          'Open the target song page (`/song/<id>`).',
          'Search `button`, `a`, `[role="button"]`, and `[role="link"]` for the first non-disabled control whose text or `aria-label` contains `extend`.',
          'After opening the extend UI, reuse the same prompt, lyrics, style, and title selectors from `generate_song`.',
          'Submit via the first enabled `create` or `generate` button and then watch the page URL and visible `/song/<id>` links for the resulting track.',
        ].join('\n'),
        tags: ['suno', 'extend', 'song-edit'],
      },
      {
        id: 'action_remix_song',
        name: 'remix_song',
        description: 'Open a song page and run Suno Remix',
        content: [
          'Open the target song page (`/song/<id>`).',
          'Search `button`, `a`, `[role="button"]`, and `[role="link"]` for the first non-disabled control whose text or `aria-label` contains `remix`.',
          'After the remix UI opens, fill prompt, lyrics, style, and title using the same selectors as `generate_song`.',
          'Submit via the first enabled `create` or `generate` button and keep the resulting song URL.',
        ].join('\n'),
        tags: ['suno', 'remix', 'song-edit'],
      },
      {
        id: 'action_edit_song',
        name: 'edit_song',
        description: 'Open a song page and run Suno Edit',
        content: [
          'Open the target song page (`/song/<id>`).',
          'Search `button`, `a`, `[role="button"]`, and `[role="link"]` for the first non-disabled control whose text or `aria-label` contains `edit`. If there is no dedicated edit control, fall back to the first matching `remix` or `extend` control only if the user intent still fits.',
          'After the edit UI opens, fill prompt, lyrics, style, and title using the same selectors as `generate_song`.',
          'Submit via the first enabled `create` or `generate` button and record the resulting song URL.',
        ].join('\n'),
        tags: ['suno', 'edit', 'song-edit'],
      },
      {
        id: 'action_list_songs',
        name: 'list_songs',
        description: 'List songs from the Suno library page',
        content: [
          SUNO_LIBRARY_GUIDANCE,
          'Return at most the strongest visible matches first and include title, URL, and cover image when present.',
        ].join('\n'),
        tags: ['suno', 'library', 'browse'],
      },
      {
        id: 'action_search_songs',
        name: 'search_songs',
        description: 'Search the visible Suno library page by title or song URL',
        content: [
          SUNO_LIBRARY_GUIDANCE,
          'Filter visible library songs by case-insensitive substring match against the normalized query in the song title or URL.',
          'If no matches are visible, keep the session on the library page and report that nothing matched instead of fabricating results.',
        ].join('\n'),
        tags: ['suno', 'library', 'search'],
      },
      {
        id: 'action_play_song',
        name: 'play_song',
        description: 'Play a Suno song from its song page',
        content: [
          'Open the target `/song/<id>` page.',
          'Search enabled `button` elements for the first control whose text or `aria-label` contains `play` but not `playlist`.',
          'Click once and verify either playback UI changes or an `<audio>` element begins exposing a `src` or `currentSrc`.',
        ].join('\n'),
        tags: ['suno', 'playback', 'audio'],
      },
      {
        id: 'action_download_audio',
        name: 'download_audio',
        description: 'Download the audio file for a Suno song',
        content: [
          'Open the target song page. If only a query is available, search the library first and open the strongest matching song URL.',
          'If no `<audio>` source is present yet, click the play button first and poll `audio.currentSrc`, `audio.src`, or `audio source.src` until a real URL appears.',
          'Prefer a direct browser download once the audio URL is known. Use the song title to derive the filename when possible.',
          'If direct download is unsupported, fall back to fetching the audio into a data URL and save that file instead.',
          'When available, also capture song title and cover art from `meta[property="og:title"]`, `meta[name="twitter:title"]`, `meta[property="og:image"]`, `meta[name="twitter:image"]`, or the main song heading or image.',
        ].join('\n'),
        tags: ['suno', 'download', 'audio'],
      },
      {
        id: 'action_google_login_assist',
        name: 'google_login_assist',
        description: 'Drive Suno sign-in through Google account selection',
        content: [
          'On the current Suno page, click a visible `log in` / `login` / `sign in` control.',
          'Then click the first provider control whose combined text, `aria-label`, or `title` contains both `google` and one of `continue`, `sign in`, `log in`, or `login`.',
          'If the Google chooser opens, extract emails from `[data-identifier], [data-email], div[role="link"], a[role="link"], li[role="link"], div[role="button"], button` and auto-pick the first visible account unless the user named a different email.',
          'If the chooser is broken with a bad-request page, navigate to `https://accounts.google.com/AccountChooser` and retry.',
          'If the page still shows Suno login buttons after the chooser step, return `needs user action` instead of pretending login finished.',
        ].join('\n'),
        tags: ['suno', 'login', 'google', 'oauth'],
      },
      {
        id: 'action_list_google_accounts',
        name: 'list_google_accounts',
        description: 'Open Google AccountChooser and list visible account emails for Suno sign-in',
        content: [
          'Navigate to `https://accounts.google.com/AccountChooser` with the Suno return URL when available.',
          'Read visible account emails from `[data-identifier], [data-email], div[role="link"], a[role="link"], li[role="link"], div[role="button"], button`.',
          'If the chooser is broken with a bad-request page, reload plain `https://accounts.google.com/AccountChooser` and retry.',
          'Return the visible emails and whether manual user action is still required.',
        ].join('\n'),
        tags: ['suno', 'login', 'google', 'accounts'],
      },
    ],
  },
  {
    id: 'seed_custom_web_google_search_console',
    name: 'Google Search Console',
    description:
      'Direct UI runbook for Google Search Console property navigation, sitemap submission, and URL inspection workflows.',
    kind: 'website',
    website: 'search.google.com',
    tags: ['google-search-console', 'seo', 'marketing', 'sitemaps', 'indexing'],
    content: [
      'Use this skill for Google Search Console when the work should be done through the browser UI instead of the custom web wrapper.',
      'Work in one Search Console tab when possible. Keep the selected property stable across sitemap and inspection steps instead of bouncing between properties.',
      'Prefer explicit property selection before any mutating action. If the requested property is not visible, stop and report that instead of guessing.',
      'For sitemap submission, use the property-scoped Sitemaps page and verify both the property and sitemap value before clicking submit.',
      'For URL inspection, use the property-scoped inspection bar and wait for the inspection state to settle before reporting status.',
    ].join('\n\n'),
    actions: [
      {
        id: 'action_open',
        name: 'open',
        description: 'Open Google Search Console',
        content: [
          'Navigate to `https://search.google.com/search-console` or reuse the current Search Console tab.',
          'If a property picker or dashboard is already open, keep that page and confirm the account is signed in.',
          'If Search Console shows a login gate, stop and report that sign-in is required.',
        ].join('\n'),
        tags: ['search-console', 'open', 'navigation'],
      },
      {
        id: 'action_open_sitemaps',
        name: 'open_sitemaps',
        description: 'Open the Sitemaps page for a specific property',
        content: [
          'Open Search Console and select the requested property exactly.',
          'Navigate to the property-scoped Sitemaps page.',
          'Verify the visible property matches the requested property before continuing.',
        ].join('\n'),
        tags: ['search-console', 'sitemaps', 'navigation'],
      },
      {
        id: 'action_submit_sitemap',
        name: 'submit_sitemap',
        description: 'Submit a sitemap for a specific Search Console property',
        content: [
          'Open the property-scoped Sitemaps page for the requested property.',
          'Find the `Add a new sitemap` input, enter the requested sitemap path or full URL, and verify the value before submission.',
          'If this is a dry run, stop after confirming the input is populated and the submit control is ready.',
          'If not a dry run, click submit once and wait for the visible submission status or confirmation text before reporting success.',
        ].join('\n'),
        tags: ['search-console', 'sitemap', 'submit', 'indexing'],
      },
      {
        id: 'action_inspect_url',
        name: 'inspect_url',
        description: 'Inspect a URL in Google Search Console for a specific property',
        content: [
          'Open Search Console under the requested property.',
          'Use the URL Inspection field or bar, enter the requested URL exactly, and start the inspection.',
          'Wait for the inspection result state to load, then report the visible indexing or status summary.',
        ].join('\n'),
        tags: ['search-console', 'inspection', 'url', 'indexing'],
      },
    ],
  },
  {
    id: 'seed_custom_web_reddit',
    name: 'Reddit',
    description:
      'Direct UI runbook for Reddit opening, searching, subreddit navigation, and popular-feed browsing.',
    kind: 'website',
    website: 'reddit.com',
    tags: ['reddit', 'community', 'social', 'search', 'subreddit'],
    content: [
      'Use this skill for Reddit when browser-native site navigation is enough and the custom web wrapper is unnecessary.',
      'Reuse the current Reddit tab when possible. Keep the search or subreddit context stable instead of opening multiple tabs for the same task.',
      'Treat subreddit routes like `/r/<name>` as canonical destinations. Prefer direct subreddit navigation when the target community is known.',
      'For search results, return the strongest visible posts or communities rather than scraping every result on the page.',
    ].join('\n\n'),
    actions: [
      {
        id: 'action_open',
        name: 'open',
        description: 'Open Reddit',
        content: [
          'Navigate to `https://www.reddit.com` or reuse the current Reddit tab.',
          'If a consent or login gate appears, clear only obvious consent UI; do not force sign-in unless the task requires it.',
        ].join('\n'),
        tags: ['reddit', 'open', 'navigation'],
      },
      {
        id: 'action_search',
        name: 'search',
        description: 'Search Reddit for a query',
        content: [
          'Use Reddit search in the current tab and submit the requested query.',
          'Prefer the top visible post or community matches first and include titles and URLs in the result.',
          'If no relevant visible results appear, report that explicitly instead of fabricating a hit.',
        ].join('\n'),
        tags: ['reddit', 'search', 'posts'],
      },
      {
        id: 'action_open_subreddit',
        name: 'open_subreddit',
        description: 'Open a specific subreddit',
        content: [
          'Normalize the requested subreddit name by removing any leading `r/` if present.',
          'Navigate directly to `https://www.reddit.com/r/<subreddit>` in the current tab.',
          'Verify the visible subreddit header matches the requested community before continuing.',
        ].join('\n'),
        tags: ['reddit', 'subreddit', 'navigation'],
      },
      {
        id: 'action_view_popular',
        name: 'view_popular',
        description: 'Open Reddit popular',
        content: [
          'Navigate to `https://www.reddit.com/r/popular/` or the equivalent Popular feed in the current Reddit tab.',
          'Return the strongest visible post titles and URLs from the feed when the user asked for results.',
        ].join('\n'),
        tags: ['reddit', 'popular', 'feed'],
      },
    ],
  },
  {
    id: 'seed_custom_web_meshy_ai',
    name: 'Meshy',
    description: 'Seeded Meshy actions.',
    kind: 'website',
    website: 'meshy.ai',
    tags: ['meshy', '3d', 'model', 'image-to-3d', 'generate', 'glb', 'texturing', 'assets'],
    content: `Primary Meshy workflow recipe.

Prefer mode=await for end-to-end completion when the user asks for finished outputs.

Execution style: stay in one Meshy workspace tab/window, run the shortest valid path to generation/download, and avoid tab churn.`,
    actions: [
      {
        id: 'action_open',
        name: 'open',
        description: 'Open Meshy workspace',
        content:
          'If already on a usable Meshy workspace tab, reuse it. Otherwise navigate once to https://www.meshy.ai/workspace and verify workspace is ready. Do not navigate to guessed subpaths like /workspace/image-to-3d. If you ever hit a 404 or "page not found", immediately return to https://www.meshy.ai/workspace.',
        tags: ['meshy', 'open', 'workspace'],
      },
      {
        id: 'action_login',
        name: 'login',
        description: 'Run Meshy login UI flow',
        content: 'Use in-page login controls and hand off to user for any required auth/2FA.',
        tags: ['meshy', 'login', 'signin', 'auth'],
      },
      {
        id: 'action_google_login_assist',
        name: 'google_login_assist',
        description: 'Assist Meshy login through Google',
        content:
          'Drive login and Continue with Google entry points, then route to Google account chooser continuation.',
        tags: ['meshy', 'google', 'oauth', 'login', 'signin', 'auth'],
      },
      {
        id: 'action_create_3d_from_text',
        name: 'create_3d_from_text',
        description: 'Generate 3D model from text prompt',
        content:
          'Open text-to-3D flow, submit prompt, start generation, then await completion/download when requested.',
        tags: ['meshy', 'create', 'generate', '3d', 'text-to-3d', 'model', 'download'],
      },
      {
        id: 'action_create_3d_from_image',
        name: 'create_3d_from_image',
        description: 'Generate 3D model from reference image',
        content:
          'Use one Meshy workspace tab at https://www.meshy.ai/workspace. If a "Getting Started" modal appears, click "Skip for now" first. Stay on workspace; do not jump to guessed paths (especially /workspace/image-to-3d). Use valid CSS selectors only (query_dom does not support :has-text). Upload the cleaned PNG via the visible upload/drop area or file input, set prompt if provided, click Generate once, then wait 30 seconds before polling every 15 seconds (up to completion timeout) for the newest generated asset/downloadable model. Download GLB (or requested format) once, track download via streamId, and wait until check_download_progress returns completed with a saved file path. Only call check_download_progress when you have a streamId from download_file. Required completion proof before success: call p1_file action="view" on the downloaded model path and include MODEL_PATH=<absolute-path> in the final response. If generation/download never reaches completed state, return STATUS=FAILED with the blocking step.',
        tags: [
          'meshy',
          'create',
          'generate',
          '3d',
          'image',
          'image-to-3d',
          'upload',
          'download',
          'glb',
          'model',
        ],
      },
      {
        id: 'action_texture_with_images',
        name: 'texture_with_images',
        description: 'Texture an existing Meshy model with image references',
        content:
          'Open target asset/task, upload texture references, start texturing, then await completion and download export.',
        tags: ['meshy', 'texture', 'texturing', 'images', 'material', 'download'],
      },
      {
        id: 'action_list_assets',
        name: 'list_assets',
        description: 'List available Meshy assets',
        content: 'Open library/workspace assets and return visible asset URLs with metadata.',
        tags: ['meshy', 'assets', 'list', 'library'],
      },
      {
        id: 'action_open_asset',
        name: 'open_asset',
        description: 'Open a specific Meshy task/asset URL',
        content: 'Navigate directly to asset/task URL and validate target page load.',
        tags: ['meshy', 'assets', 'open', 'task'],
      },
      {
        id: 'action_download_asset',
        name: 'download_asset',
        description: 'Download a single Meshy asset',
        content:
          'Open asset URL/task, pick preferred format (default GLB), and download file plus textures when requested.',
        tags: ['meshy', 'assets', 'download', 'glb', 'export'],
      },
      {
        id: 'action_download_all_assets',
        name: 'download_all_assets',
        description: 'Bulk download currently discoverable Meshy assets',
        content:
          'Scroll library, discover asset links, then iterate downloads with limit/format controls.',
        tags: ['meshy', 'assets', 'bulk-download', 'download', 'export'],
      },
      {
        id: 'action_rig_humanoid',
        name: 'rig_humanoid',
        description: 'Run humanoid rigging flow',
        content:
          'Open target model task, start rigging flow, await completion, and export rigged asset when available.',
        tags: ['meshy', 'rig', 'humanoid', 'character', 'model'],
      },
    ],
  },
  {
    id: 'seed_custom_web_google',
    name: 'Google',
    description: 'Seeded Google actions.',
    kind: 'website',
    website: 'google.com',
    tags: ['google', 'search', 'maps', 'gmail', 'calendar'],
    content:
      'Google web navigation and search workflow, including Gmail/Calendar entry points and account switching.',
    actions: [
      {
        id: 'action_open',
        name: 'open',
        description: 'Open Google homepage',
        content: 'Navigate to https://www.google.com.',
        tags: ['google', 'open'],
      },
      {
        id: 'action_search',
        name: 'search',
        description: 'Run standard Google web search',
        content: 'Navigate to https://www.google.com/search?q=<query>.',
        tags: ['google', 'search'],
      },
      {
        id: 'action_search_images',
        name: 'search_images',
        description: 'Run Google Images search',
        content: 'Navigate to search URL with tbm=isch for the given query.',
        tags: ['google', 'images', 'search'],
      },
      {
        id: 'action_search_news',
        name: 'search_news',
        description: 'Run Google News search',
        content: 'Navigate to search URL with tbm=nws for the given query.',
        tags: ['google', 'news', 'search'],
      },
      {
        id: 'action_latest_news',
        name: 'latest_news',
        description: 'Open Google News top stories',
        content: 'Navigate to https://news.google.com/topstories.',
        tags: ['google', 'news', 'top-stories'],
      },
      {
        id: 'action_search_maps',
        name: 'search_maps',
        description: 'Run Google Maps query',
        content: 'Navigate to https://www.google.com/maps/search/?api=1&query=<query>.',
        tags: ['google', 'maps', 'search'],
      },
      {
        id: 'action_open_gmail',
        name: 'open_gmail',
        description: 'Open Gmail',
        content: 'Navigate to https://mail.google.com.',
        tags: ['google', 'gmail'],
      },
      {
        id: 'action_open_calendar',
        name: 'open_calendar',
        description: 'Open Google Calendar',
        content: 'Navigate to https://calendar.google.com.',
        tags: ['google', 'calendar'],
      },
      {
        id: 'action_switch_account',
        name: 'switch_account',
        description: 'Open Google account chooser',
        content: 'Navigate to Google AccountChooser with continue URL back to Google.',
        tags: ['google', 'account', 'switch'],
      },
      {
        id: 'action_google_login_assist',
        name: 'google_login_assist',
        description: 'Guide Google login flow for downstream tools/sites',
        content:
          'Open Google AccountChooser with provided continueUrl so user can complete login and return.',
        tags: ['google', 'oauth', 'login'],
      },
      {
        id: 'action_click_continue_with_google',
        name: 'click_continue_with_google',
        description: 'Click Continue with Google in current browser window',
        content:
          'Use the provided windowId and click the visible Continue/Sign in with Google button without navigating away first, then report the post-click login stage.',
        tags: ['google', 'oauth', 'login', 'button', 'continue'],
      },
    ],
  },
  {
    id: 'seed_custom_web_google_analytics',
    name: 'Google Analytics',
    description: 'Google Analytics Advisor read-only ask workflow for GA4 metrics/reporting.',
    kind: 'website',
    website: 'analytics.google.com',
    tags: [
      'google',
      'analytics',
      'ga4',
      'advisor',
      'ask',
      'users',
      'active-users',
      'sessions',
      'traffic',
      'reports',
      'yesterday',
    ],
    content:
      'Use this read-only skill to ask Analytics Advisor questions in Google Analytics with no approval flow. The ask action is query-only and must not create, update, or delete Analytics resources. It must click/open the Analytics Advisor button/panel (not the top search bar), click the \"Type message\" input, rewrite user wording into GA4-native metrics/dimensions/date ranges (for example: \"How many users did we have yesterday?\" -> active users + yesterday), press Send, and return the visible Advisor response.',
    actions: [
      {
        id: 'action_ask',
        name: 'ask',
        description: 'Ask Analytics Advisor (read-only query)',
        content:
          'Navigate to Google Analytics, open Analytics Advisor via the Advisor button, click the \"Type message\" input, rewrite the request into GA4-native terms (for example active users, sessions, traffic, or event count with tool-event filters and explicit date ranges like yesterday), press Send in Advisor only (never the global search field), and summarize the visible Advisor response. This action is query-only and must not create, update, or delete Analytics resources.',
        tags: [
          'google_analytics',
          'advisor',
          'ask',
          'ga4',
          'users',
          'active_users',
          'sessions',
          'traffic',
          'reporting',
          'yesterday',
        ],
      },
    ],
  },
  {
    id: 'seed_custom_web_gmail',
    name: 'Gmail',
    description: 'Gmail inbox, compose, and send workflows.',
    kind: 'website',
    website: 'mail.google.com',
    tags: ['gmail', 'email', 'google', 'inbox', 'compose'],
    content:
      'Use this skill for reading, searching, composing, and sending email in Gmail, including account switching and Google auth handoff.',
    actions: [
      {
        id: 'action_open',
        name: 'open',
        description: 'Open Gmail inbox',
        content:
          'Navigate to https://mail.google.com and confirm Inbox (or account chooser) is visible.',
        tags: ['gmail', 'open', 'inbox'],
      },
      {
        id: 'action_list_messages',
        name: 'list_messages',
        description: 'List inbox messages',
        content:
          'Open Inbox and read visible message rows (sender, subject, timestamp, unread state).',
        tags: ['gmail', 'list', 'messages', 'inbox'],
      },
      {
        id: 'action_search_messages',
        name: 'search_messages',
        description: 'Search Gmail messages',
        content:
          'Use Gmail search box with query text (subject/from/body/date filters when provided) and return matching rows.',
        tags: ['gmail', 'search', 'messages'],
      },
      {
        id: 'action_read_thread',
        name: 'read_thread',
        description: 'Open and read an email thread',
        content:
          'Open target message/thread and extract the latest message body plus key metadata.',
        tags: ['gmail', 'read', 'thread'],
      },
      {
        id: 'action_compose_email',
        name: 'compose_email',
        description: 'Compose an email draft',
        content: `Open Compose and fill To/Subject/Body.

Recipient guidance:
- Prefer exact email addresses (for example allen@aglit.ai) over display names.
- If only a name is provided, pick exactly one suggestion and stop; do not click multiple suggestions.

Draft preflight before handoff:
- To recipient must be resolved (input no longer has raw unresolved recipient text).
- Subject and body must be non-empty.

If recipient resolution fails, keep as draft and report the blocking reason instead of forcing send.`,
        tags: ['gmail', 'compose', 'draft'],
      },
      {
        id: 'action_attach_file',
        name: 'attach_file',
        description: 'Attach file(s) to a Gmail draft',
        content: `Attach one or more local files to the currently open Gmail draft.

Attachment behavior:
- Prefer exact absolute file paths when available.
- Use Gmail's file input/upload control directly.
- Confirm each attachment appears in the draft UI before proceeding.

If a file path is missing or upload fails, keep the draft unsent and report the exact failing file.`,
        tags: ['gmail', 'attach', 'attachment', 'file', 'draft'],
      },
      {
        id: 'action_send_email',
        name: 'send_email',
        description: 'Compose and send email',
        content: `Compose email with recipients/subject/body, then send.

Send behavior:
- Use exact email recipient values when available.
- Click the Gmail Send button directly (p1_browser action="click" on the Send button selector).
- Do not submit multiple sends for the same draft.

Required verification:
- Confirm "Message sent" toast appears.
- Search Gmail with: in:sent "<subject>" and confirm the message exists in results.

If verification fails, keep draft state and report exact failure point.`,
        tags: ['gmail', 'send', 'email'],
      },
      {
        id: 'action_draft_reply',
        name: 'draft_reply',
        description: 'Draft a reply in an existing thread',
        content:
          'Open target thread, create reply draft with requested tone/content, and keep it editable unless send is requested.',
        tags: ['gmail', 'reply', 'draft'],
      },
      {
        id: 'action_switch_account',
        name: 'switch_account',
        description: 'Switch Google account for Gmail',
        content:
          'Open Google Account Chooser with continue URL back to Gmail and switch to requested account.',
        tags: ['gmail', 'google', 'account', 'switch'],
      },
      {
        id: 'action_google_login_assist',
        name: 'google_login_assist',
        description: 'Assist Google sign-in flow for Gmail',
        content: 'Guide login through Google account chooser and return to Gmail inbox context.',
        tags: ['gmail', 'google', 'oauth', 'login'],
      },
    ],
  },
  {
    id: 'seed_custom_web_google_calendar',
    name: 'Google Calendar',
    description: 'Google Calendar scheduling and invite workflows.',
    kind: 'website',
    website: 'calendar.google.com',
    tags: ['google', 'calendar', 'events', 'schedule', 'invite'],
    content:
      'Use this skill for viewing schedules, creating/updating events, and inviting attendees in Google Calendar.',
    actions: [
      {
        id: 'action_open',
        name: 'open',
        description: 'Open Google Calendar',
        content:
          'Navigate to https://calendar.google.com and confirm calendar grid or event list is visible.',
        tags: ['google_calendar', 'open'],
      },
      {
        id: 'action_list_events',
        name: 'list_events',
        description: 'List events for a date range',
        content:
          'Open requested date/day/week view and return visible events with time, title, and attendees when visible.',
        tags: ['google_calendar', 'list', 'events'],
      },
      {
        id: 'action_create_event',
        name: 'create_event',
        description: 'Create a new calendar event',
        content: `Create event with title/date/time/location/notes and save once.

Attendee guidance:
- Prefer exact attendee email addresses over name-only entries.
- Ensure attendee input is resolved before save (not left as raw text).

Verification:
- Confirm event save success status (for example "Event saved").`,
        tags: ['google_calendar', 'create', 'event'],
      },
      {
        id: 'action_invite_attendees',
        name: 'invite_attendees',
        description: 'Add attendees to an event',
        content: `Open event details, add attendee emails, and save changes.

Rules:
- Add attendees by exact email when possible.
- Resolve each attendee once (avoid duplicate/ambiguous attendee selections).
- If attendee resolution fails, stop and report the unresolved attendee.`,
        tags: ['google_calendar', 'invite', 'attendees'],
      },
      {
        id: 'action_send_invite',
        name: 'send_invite',
        description: 'Create event and send invite',
        content: `Create/open target event, add attendees, then send invites.

Invite behavior:
- Ensure at least one resolved attendee email is present before save.
- Save event, then confirm the invite-send step completed when prompted.

Required verification:
- Event save confirmation is visible (for example "Event saved").
- No warning like "No guests added to the event".

If invite send is not confirmed, report the exact blocked step.`,
        tags: ['google_calendar', 'send', 'invite'],
      },
      {
        id: 'action_update_event',
        name: 'update_event',
        description: 'Update existing calendar event',
        content: 'Edit event fields (title/time/location/notes/attendees) and save updates.',
        tags: ['google_calendar', 'update', 'event'],
      },
      {
        id: 'action_delete_event',
        name: 'delete_event',
        description: 'Delete or cancel calendar event',
        content:
          'Open target event, delete it, and confirm cancellation behavior for attendees when applicable.',
        tags: ['google_calendar', 'delete', 'event'],
      },
      {
        id: 'action_switch_account',
        name: 'switch_account',
        description: 'Switch Google account for Calendar',
        content:
          'Open Google Account Chooser with continue URL back to Calendar and switch account.',
        tags: ['google_calendar', 'google', 'account', 'switch'],
      },
      {
        id: 'action_google_login_assist',
        name: 'google_login_assist',
        description: 'Assist Google sign-in flow for Calendar',
        content: 'Guide login through Google account chooser and return to Google Calendar.',
        tags: ['google_calendar', 'google', 'oauth', 'login'],
      },
    ],
  },
  {
    id: 'seed_custom_web_google_sheets',
    name: 'Google Sheets (Gemini Proxy)',
    description: 'Seeded Google Sheets actions.',
    kind: 'website',
    website: 'docs.google.com',
    tags: ['google', 'sheets', 'gemini', 'spreadsheet'],
    content: `Google Sheets + Gemini panel workflow recipe.

Default sheet target was a shared docs.google.com spreadsheet URL; this skill keeps the same action model.`,
    actions: [
      {
        id: 'action_open',
        name: 'open',
        description: 'Open default Google Sheet',
        content: 'Navigate to target sheet URL under docs.google.com/spreadsheets.',
        tags: ['google_sheets', 'open'],
      },
      {
        id: 'action_open_sheet',
        name: 'open_sheet',
        description: 'Open explicit Google Sheet URL',
        content:
          'Validate sheetUrl is docs.google.com/spreadsheets and navigate to it, optionally reusing window.',
        tags: ['google_sheets', 'open', 'sheet'],
      },
      {
        id: 'action_open_gemini',
        name: 'open_gemini',
        description: 'Open the in-sheet Gemini panel',
        content:
          'Inside the target sheet, click Ask Gemini (or equivalent fallback control) to open side panel.',
        tags: ['google_sheets', 'gemini', 'panel'],
      },
      {
        id: 'action_switch_account',
        name: 'switch_account',
        description: 'Switch Google account for sheet access',
        content: 'Open Google AccountChooser with continue URL back to Google Sheets.',
        tags: ['google_sheets', 'google', 'account', 'switch'],
      },
      {
        id: 'action_ask_gemini',
        name: 'ask_gemini',
        description: 'Send spreadsheet prompt to in-sheet Gemini',
        content:
          'Ensure Gemini panel is open, focus input, submit prompt, and read panel response text.',
        tags: ['google_sheets', 'gemini', 'ask'],
      },
      {
        id: 'action_format_sheet',
        name: 'format_sheet',
        description: 'Request formatting changes through Gemini',
        content:
          'Open sheet and Gemini panel, submit formatting prompt, and capture resulting response text.',
        tags: ['google_sheets', 'gemini', 'format'],
      },
      {
        id: 'action_analyze_sheet',
        name: 'analyze_sheet',
        description: 'Request spreadsheet analysis through Gemini',
        content:
          'Open sheet and Gemini panel, submit analysis prompt or default analysis request, and read response.',
        tags: ['google_sheets', 'gemini', 'analyze'],
      },
      {
        id: 'action_modify_sheet',
        name: 'modify_sheet',
        description: 'Request data/structure edits through Gemini',
        content:
          'Open sheet and Gemini panel, submit edit prompt, and verify response describing requested modifications.',
        tags: ['google_sheets', 'gemini', 'modify'],
      },
    ],
  },
  {
    id: 'seed_custom_web_youtube',
    name: 'YouTube',
    description: 'Seeded YouTube actions.',
    kind: 'website',
    website: 'youtube.com',
    tags: ['youtube', 'video', 'transcription', 'google-login'],
    content:
      'YouTube navigation workflow with search/play plus transcript extraction and Google login assist.',
    actions: [
      {
        id: 'action_open',
        name: 'open',
        description: 'Open YouTube homepage',
        content: 'Navigate to https://www.youtube.com.',
        tags: ['youtube', 'open'],
      },
      {
        id: 'action_search',
        name: 'search',
        description: 'Search YouTube videos',
        content: 'Navigate to /results?search_query=<query>.',
        tags: ['youtube', 'search'],
      },
      {
        id: 'action_play',
        name: 'play',
        description: 'Search and play the first result',
        content: 'Run search query, click first video result, and return playback page metadata.',
        tags: ['youtube', 'play', 'search'],
      },
      {
        id: 'action_get_transcription',
        name: 'get_transcription',
        description: 'Extract captions/transcription for target video',
        content:
          'Resolve target via videoUrl/videoId/query, extract caption metadata via browser JS, parse captions, and return transcript entries (truncate with path when long).',
        tags: ['youtube', 'transcript', 'captions'],
      },
      {
        id: 'action_google_login_assist',
        name: 'google_login_assist',
        description: 'Assist YouTube sign-in via Google',
        content:
          'Open YouTube login surface, click Continue with Google when available, and route through AccountChooser.',
        tags: ['youtube', 'google', 'oauth', 'login'],
      },
    ],
  },
  {
    id: 'seed_custom_comfy_ui',
    name: 'ComfyUI',
    description: 'Seeded ComfyUI actions.',
    kind: 'app',
    appId: 'comfyui',
    tags: ['comfyui', 'image', 'generation', 'local'],
    content: `Local ComfyUI helper workflow recipe.

Keep status/open_ui behavior against http://127.0.0.1:<port>.

When runtime/models are missing, use p1_video install/start/open_ui flows to prepare Comfy and model assets before generation tasks.`,
    actions: [
      {
        id: 'action_status',
        name: 'status',
        description: 'Check local ComfyUI health endpoint',
        content:
          'Probe http://127.0.0.1:<port>/system_stats with timeout and report healthy/unhealthy. In skills mode, you may also call p1_video action="status" for install/running/health fields.',
        tags: ['comfyui', 'status', 'healthcheck'],
      },
      {
        id: 'action_open_ui',
        name: 'open_ui',
        description: 'Open local ComfyUI UI in browser',
        content:
          'Open http://127.0.0.1:<port>. In skills mode prefer p1_video action="open_ui" so runtime auto-starts if needed.',
        tags: ['comfyui', 'open', 'ui'],
      },
      {
        id: 'action_install_runtime',
        name: 'install_runtime',
        description: 'Install ComfyUI runtime and model dependencies',
        content:
          'Use p1_video action="install" to clone/prepare Comfy runtime and download required model assets; return resolved comfy_root plus missing/installed model summary.',
        tags: ['comfyui', 'install', 'models', 'runtime'],
      },
      {
        id: 'action_start_runtime',
        name: 'start_runtime',
        description: 'Start ComfyUI runtime',
        content:
          'Use p1_video action="start" (or p1_image action="load" on macOS image flows), wait for health readiness, then return running PID/port.',
        tags: ['comfyui', 'start', 'runtime'],
      },
      {
        id: 'action_stop_runtime',
        name: 'stop_runtime',
        description: 'Stop ComfyUI runtime',
        content:
          'Stop background runtime using p1_video action="stop" (or p1_image action="unload" for image worker flows) and confirm process exit.',
        tags: ['comfyui', 'stop', 'runtime'],
      },
    ],
  },
  {
    id: 'seed_custom_musescore',
    name: 'MuseScore',
    description: 'Seeded MuseScore actions.',
    kind: 'app',
    appId: 'org.musescore.MuseScore',
    tags: ['musescore', 'music', 'notation', 'install'],
    content: 'MuseScore install/setup, app automation, and export workflows.',
    actions: [
      {
        id: 'action_check_install',
        name: 'check_install',
        description: 'Check MuseScore install',
        content: 'Verify executable/install state.',
        tags: ['musescore', 'install', 'check'],
      },
      {
        id: 'action_install_musescore',
        name: 'install_musescore',
        description: 'Install MuseScore',
        content: 'Install MuseScore and verify executable path.',
        tags: ['musescore', 'install'],
      },
      {
        id: 'action_install_mcp_plugin',
        name: 'install_mcp_plugin',
        description: 'Install MuseScore MCP plugin',
        content: 'Install MCP plugin into MuseScore plugin path.',
        tags: ['musescore', 'plugin', 'install'],
      },
      {
        id: 'action_open_app',
        name: 'open_app',
        description: 'Open MuseScore',
        content: 'Launch MuseScore, optionally with a score file.',
        tags: ['musescore', 'open'],
      },
      {
        id: 'action_view_app',
        name: 'view_app',
        description: 'View MuseScore window',
        content: 'Capture and return current MuseScore view metadata.',
        tags: ['musescore', 'view'],
      },
      {
        id: 'action_create_c_major_scale',
        name: 'create_c_major_scale',
        description: 'Create C major scale score',
        content: 'Generate a basic C major scale score artifact.',
        tags: ['musescore', 'create'],
      },
      {
        id: 'action_export_pdf',
        name: 'export_pdf',
        description: 'Export score as PDF',
        content: 'Export score/project to PDF output path.',
        tags: ['musescore', 'export', 'pdf'],
      },
      {
        id: 'action_export_audio',
        name: 'export_audio',
        description: 'Export score as audio',
        content: 'Export score/project to audio format (e.g. mp3).',
        tags: ['musescore', 'export', 'audio'],
      },
      {
        id: 'action_export_musicxml',
        name: 'export_musicxml',
        description: 'Export score as MusicXML',
        content: 'Export score/project to MusicXML output.',
        tags: ['musescore', 'export', 'musicxml'],
      },
      {
        id: 'action_render_c_major_scale',
        name: 'render_c_major_scale',
        description: 'Render C major scale outputs',
        content: 'Generate C major scale and render export outputs.',
        tags: ['musescore', 'render'],
      },
    ],
  },
  {
    id: 'seed_custom_blender',
    name: 'Blender CAD',
    description: 'Seeded Blender actions.',
    kind: 'app',
    appId: 'org.blenderfoundation.blender',
    tags: ['blender', '3d', 'cad'],
    content: 'Blender CAD-style open/import/model/edit/export workflows.',
    actions: [
      {
        id: 'action_open_app',
        name: 'open_app',
        description: 'Open Blender',
        content: 'Launch Blender application.',
        tags: ['blender', 'open'],
      },
      {
        id: 'action_view_app',
        name: 'view_app',
        description: 'View Blender window',
        content: 'Capture Blender window metadata.',
        tags: ['blender', 'view'],
      },
      {
        id: 'action_open_file',
        name: 'open_file',
        description: 'Open Blender project file',
        content: 'Open a .blend or supported mesh file.',
        tags: ['blender', 'file', 'open'],
      },
      {
        id: 'action_view_file',
        name: 'view_file',
        description: 'View Blender file context',
        content: 'Open/view target file context in Blender workflow.',
        tags: ['blender', 'file', 'view'],
      },
      {
        id: 'action_download_asset',
        name: 'download_asset',
        description: 'Download asset for Blender',
        content: 'Download remote asset for import.',
        tags: ['blender', 'asset', 'download'],
      },
      {
        id: 'action_new_scene',
        name: 'new_scene',
        description: 'Create new scene',
        content: 'Reset/create a new Blender scene.',
        tags: ['blender', 'scene'],
      },
      {
        id: 'action_add_primitive',
        name: 'add_primitive',
        description: 'Add primitive mesh',
        content: 'Add cube/sphere/cylinder/cone/plane/torus.',
        tags: ['blender', 'primitive'],
      },
      {
        id: 'action_add_ground_plane',
        name: 'add_ground_plane',
        description: 'Add ground plane',
        content: 'Add configured ground plane object.',
        tags: ['blender', 'ground'],
      },
      {
        id: 'action_add_aglit_avatar_scene',
        name: 'add_aglit_avatar_scene',
        description: 'Add Aglit avatar scene setup',
        content: 'Create predefined scene elements for avatar workflow.',
        tags: ['blender', 'avatar'],
      },
      {
        id: 'action_list_blend_assets',
        name: 'list_blend_assets',
        description: 'List .blend assets',
        content: 'List importable assets from .blend library.',
        tags: ['blender', 'asset', 'list'],
      },
      {
        id: 'action_import_blend_asset',
        name: 'import_blend_asset',
        description: 'Import .blend asset',
        content: 'Append/link selected assets from .blend library.',
        tags: ['blender', 'asset', 'import'],
      },
      {
        id: 'action_import_mesh',
        name: 'import_mesh',
        description: 'Import mesh file',
        content: 'Import STL/OBJ/GLB mesh file.',
        tags: ['blender', 'mesh', 'import'],
      },
      {
        id: 'action_set_world_background',
        name: 'set_world_background',
        description: 'Set world background',
        content: 'Apply color/HDRI background settings.',
        tags: ['blender', 'world'],
      },
      {
        id: 'action_set_viewport_shading',
        name: 'set_viewport_shading',
        description: 'Set viewport shading',
        content: 'Switch viewport shading mode.',
        tags: ['blender', 'viewport'],
      },
      {
        id: 'action_add_light',
        name: 'add_light',
        description: 'Add light object',
        content: 'Add configured light to scene.',
        tags: ['blender', 'light'],
      },
      {
        id: 'action_add_light_preset',
        name: 'add_light_preset',
        description: 'Add light preset',
        content: 'Apply preset lighting setup.',
        tags: ['blender', 'light', 'preset'],
      },
      {
        id: 'action_remove_material_faces',
        name: 'remove_material_faces',
        description: 'Remove faces by material',
        content: 'Delete geometry faces matching material selection.',
        tags: ['blender', 'material'],
      },
      {
        id: 'action_transform',
        name: 'transform',
        description: 'Transform object',
        content: 'Apply location/rotation/scale transforms.',
        tags: ['blender', 'transform'],
      },
      {
        id: 'action_delete_object',
        name: 'delete_object',
        description: 'Delete object',
        content: 'Delete target object from scene.',
        tags: ['blender', 'delete'],
      },
      {
        id: 'action_boolean',
        name: 'boolean',
        description: 'Run boolean operation',
        content: 'Apply union/difference/intersect operation.',
        tags: ['blender', 'boolean'],
      },
      {
        id: 'action_list_objects',
        name: 'list_objects',
        description: 'List scene objects',
        content: 'Return objects in current scene.',
        tags: ['blender', 'list'],
      },
      {
        id: 'action_save_project',
        name: 'save_project',
        description: 'Save project',
        content: 'Save .blend project to path.',
        tags: ['blender', 'save'],
      },
      {
        id: 'action_export_mesh',
        name: 'export_mesh',
        description: 'Export mesh',
        content: 'Export target mesh as stl/obj/glb.',
        tags: ['blender', 'export'],
      },
    ],
  },
  {
    id: 'seed_custom_gimp',
    name: 'GIMP',
    description: 'Seeded GIMP actions.',
    kind: 'app',
    appId: 'GIMP.GIMP',
    tags: ['gimp', 'image', 'install', 'editing'],
    content: 'GIMP install/status/open workflows with MCP setup.',
    actions: [
      {
        id: 'action_install',
        name: 'install',
        description: 'Install GIMP',
        content: 'Install GIMP application and dependencies.',
        tags: ['gimp', 'install'],
      },
      {
        id: 'action_status',
        name: 'status',
        description: 'Check GIMP status',
        content: 'Check install/executable/plugin status.',
        tags: ['gimp', 'status'],
      },
      {
        id: 'action_open_app',
        name: 'open_app',
        description: 'Open GIMP',
        content: 'Launch GIMP application.',
        tags: ['gimp', 'open'],
      },
      {
        id: 'action_setup_mcp',
        name: 'setup_mcp',
        description: 'Setup GIMP MCP integration',
        content: 'Configure gimp-mcp plugin/bundle and provider setup.',
        tags: ['gimp', 'mcp', 'setup'],
      },
    ],
  },
  {
    id: 'seed_custom_kdenlive',
    name: 'Kdenlive Video Editor',
    description: 'Seeded Kdenlive actions.',
    kind: 'app',
    appId: 'org.kde.kdenlive',
    tags: ['kdenlive', 'video', 'editing'],
    content: 'Kdenlive open/edit/render workflows.',
    actions: [
      {
        id: 'action_check_install',
        name: 'check_install',
        description: 'Check Kdenlive install',
        content: 'Verify kdenlive/ffmpeg/ffprobe availability.',
        tags: ['kdenlive', 'install', 'check'],
      },
      {
        id: 'action_open_app',
        name: 'open_app',
        description: 'Open Kdenlive',
        content: 'Launch Kdenlive application.',
        tags: ['kdenlive', 'open'],
      },
      {
        id: 'action_open_project',
        name: 'open_project',
        description: 'Open Kdenlive project',
        content: 'Open .kdenlive project file.',
        tags: ['kdenlive', 'project', 'open'],
      },
      {
        id: 'action_render_project',
        name: 'render_project',
        description: 'Render Kdenlive project',
        content: 'Render project using preset/output options.',
        tags: ['kdenlive', 'render'],
      },
      {
        id: 'action_stitch_clips',
        name: 'stitch_clips',
        description: 'Stitch clips',
        content: 'Concatenate clips in order into output.',
        tags: ['kdenlive', 'clips'],
      },
      {
        id: 'action_add_audio',
        name: 'add_audio',
        description: 'Add or mix audio',
        content: 'Mix/replace audio track in video.',
        tags: ['kdenlive', 'audio'],
      },
      {
        id: 'action_add_subtitles',
        name: 'add_subtitles',
        description: 'Add subtitles',
        content: 'Burn or mux subtitle track into output.',
        tags: ['kdenlive', 'subtitles'],
      },
      {
        id: 'action_simple_edit',
        name: 'simple_edit',
        description: 'Run simple edit flow',
        content: 'Execute no-fork edit flow across clips/audio/subtitles.',
        tags: ['kdenlive', 'edit'],
      },
    ],
  },
  {
    id: 'seed_custom_spotify',
    name: 'Spotify',
    description: 'Seeded Spotify actions.',
    kind: 'app',
    appId: 'com.spotify.client',
    website: 'spotify.com',
    tags: ['spotify', 'music', 'playback'],
    content: 'Spotify open/search/play workflows.',
    actions: [
      {
        id: 'action_open',
        name: 'open',
        description: 'Open Spotify',
        content: 'Launch or focus Spotify app.',
        tags: ['spotify', 'open'],
      },
      {
        id: 'action_search',
        name: 'search',
        description: 'Search Spotify',
        content: 'Search Spotify for query.',
        tags: ['spotify', 'search'],
      },
      {
        id: 'action_play',
        name: 'play',
        description: 'Play on Spotify',
        content: 'Play current or query-based result.',
        tags: ['spotify', 'play'],
      },
    ],
  },
  {
    id: 'seed_custom_aglit',
    name: 'Aglit',
    description: 'Seeded Aglit app actions.',
    kind: 'app',
    appId: 'ai.aglit.desktop',
    tags: ['aglit', 'debug', 'self-test'],
    content: 'Aglit desktop app open/view/debug and UI automation actions.',
    actions: [
      {
        id: 'action_open',
        name: 'open',
        description: 'Open Aglit app',
        content: 'Launch/focus Aglit desktop app.',
        tags: ['aglit', 'open'],
      },
      {
        id: 'action_view',
        name: 'view',
        description: 'View Aglit UI',
        content: 'Capture visible UI and element metadata.',
        tags: ['aglit', 'view'],
      },
      {
        id: 'action_launch_agent',
        name: 'launch_agent',
        description: 'Launch agent',
        content: 'Launch agent by name or ID.',
        tags: ['aglit', 'agent'],
      },
      {
        id: 'action_execute_js',
        name: 'execute_js',
        description: 'Execute app JavaScript',
        content: 'Run JS in renderer context for debugging.',
        tags: ['aglit', 'debug', 'js'],
      },
      {
        id: 'action_view_logs',
        name: 'view_logs',
        description: 'View logs',
        content: 'Read app/service logs by source.',
        tags: ['aglit', 'logs'],
      },
      {
        id: 'action_click',
        name: 'click',
        description: 'Click UI element',
        content: 'Click by label/index or coordinates.',
        tags: ['aglit', 'click'],
      },
      {
        id: 'action_type',
        name: 'type',
        description: 'Type text',
        content: 'Type text into focused field.',
        tags: ['aglit', 'type'],
      },
    ],
  },
  {
    id: 'seed_custom_bambu',
    name: 'Bambu Printer',
    description: 'Seeded Bambu printer actions.',
    kind: 'general',
    website: 'bambulab.com',
    tags: ['bambu', 'printer', '3d-printing', 'hardware'],
    content: 'Bambu LAN/cloud printer control, camera, and print submission workflows.',
    actions: [
      {
        id: 'action_list_printers',
        name: 'list_printers',
        description: 'List printers',
        content: 'List available Bambu printers.',
        tags: ['bambu', 'list'],
      },
      {
        id: 'action_get_status',
        name: 'get_status',
        description: 'Get printer status',
        content: 'Fetch current printer status/telemetry.',
        tags: ['bambu', 'status'],
      },
      {
        id: 'action_light_on',
        name: 'light_on',
        description: 'Turn light on',
        content: 'Enable printer light.',
        tags: ['bambu', 'light'],
      },
      {
        id: 'action_light_off',
        name: 'light_off',
        description: 'Turn light off',
        content: 'Disable printer light.',
        tags: ['bambu', 'light'],
      },
      {
        id: 'action_pause_print',
        name: 'pause_print',
        description: 'Pause print',
        content: 'Pause active print job.',
        tags: ['bambu', 'print'],
      },
      {
        id: 'action_resume_print',
        name: 'resume_print',
        description: 'Resume print',
        content: 'Resume paused print job.',
        tags: ['bambu', 'print'],
      },
      {
        id: 'action_stop_print',
        name: 'stop_print',
        description: 'Stop print',
        content: 'Stop/cancel active print job.',
        tags: ['bambu', 'print'],
      },
      {
        id: 'action_get_camera_url',
        name: 'get_camera_url',
        description: 'Get camera URL',
        content: 'Resolve camera stream URL.',
        tags: ['bambu', 'camera'],
      },
      {
        id: 'action_open_camera',
        name: 'open_camera',
        description: 'Open camera stream',
        content: 'Open printer camera stream endpoint.',
        tags: ['bambu', 'camera'],
      },
      {
        id: 'action_get_camera_snapshot',
        name: 'get_camera_snapshot',
        description: 'Capture camera snapshot',
        content: 'Fetch single camera snapshot image.',
        tags: ['bambu', 'camera', 'snapshot'],
      },
      {
        id: 'action_emit_live_stream',
        name: 'emit_live_stream',
        description: 'Emit live stream metadata',
        content: 'Emit stream metadata for session/live stream.',
        tags: ['bambu', 'stream'],
      },
      {
        id: 'action_send_print',
        name: 'send_print',
        description: 'Submit print job',
        content: 'Submit file/job payload to printer endpoint.',
        tags: ['bambu', 'print', 'submit'],
      },
    ],
  },
];

const BASIC_WEBSITE_SEED_SKILLS: readonly SeedSkillPreset[] = [
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_amazon',
    name: 'Amazon',
    website: 'amazon.com',
    tags: ['shopping', 'retail'],
    actions: ['open', 'search', 'view_cart', 'track_orders', 'view_deals', 'view_lists'],
    actionUrls: {
      search: 'https://www.amazon.com/s?k=<query>',
      view_cart: 'https://www.amazon.com/gp/cart/view.html',
      track_orders: 'https://www.amazon.com/gp/your-account/order-history',
      view_deals: 'https://www.amazon.com/deals',
      view_lists: 'https://www.amazon.com/hz/wishlist/ls',
    },
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_blockchain_explorer',
    name: 'Blockchain Explorer',
    website: 'blockchain.com',
    tags: ['crypto', 'blockchain'],
    actions: ['get_transactions', 'get_address_info'],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_claude',
    name: 'Claude',
    website: 'claude.ai',
    tags: ['ai', 'assistant'],
    actions: [
      'open',
      'ask',
      'search_conversations',
      'new_chat',
      'open_settings',
      'google_login_assist',
    ],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_cloudflare',
    name: 'Cloudflare',
    website: 'cloudflare.com',
    tags: ['infra', 'devops'],
    actions: [
      'open',
      'view_domains',
      'register_domain',
      'view_dns',
      'view_waf',
      'view_firewall_rules',
      'view_analytics',
      'view_security_analytics',
      'view_ssl',
      'view_workers',
      'view_pages',
      'view_r2',
      'view_zero_trust',
    ],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_cnn',
    name: 'CNN',
    website: 'cnn.com',
    tags: ['news'],
    actions: ['latest_news', 'get_news_stores', 'get_news_article', 'get_news_articles'],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_bbc',
    name: 'BBC',
    website: 'bbc.com',
    tags: ['news'],
    actions: ['latest_news', 'get_news_stores', 'get_news_article', 'get_news_articles'],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_reuters',
    name: 'Reuters',
    website: 'reuters.com',
    tags: ['news'],
    actions: ['latest_news', 'get_news_stores', 'get_news_article', 'get_news_articles'],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_apnews',
    name: 'AP News',
    website: 'apnews.com',
    tags: ['news'],
    actions: ['latest_news', 'get_news_stores', 'get_news_article', 'get_news_articles'],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_nytimes',
    name: 'New York Times',
    website: 'nytimes.com',
    tags: ['news'],
    actions: ['latest_news', 'get_news_stores', 'get_news_article', 'get_news_articles'],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_washingtonpost',
    name: 'Washington Post',
    website: 'washingtonpost.com',
    tags: ['news'],
    actions: ['latest_news', 'get_news_stores', 'get_news_article', 'get_news_articles'],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_nbcnews',
    name: 'NBC News',
    website: 'nbcnews.com',
    tags: ['news'],
    actions: ['latest_news', 'get_news_stores', 'get_news_article', 'get_news_articles'],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_cbsnews',
    name: 'CBS News',
    website: 'cbsnews.com',
    tags: ['news'],
    actions: ['latest_news', 'get_news_stores', 'get_news_article', 'get_news_articles'],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_abcnews',
    name: 'ABC News',
    website: 'abcnews.go.com',
    tags: ['news'],
    actions: ['latest_news', 'get_news_stores', 'get_news_article', 'get_news_articles'],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_confluence',
    name: 'Confluence',
    website: 'atlassian.com/software/confluence',
    tags: ['wiki', 'docs'],
    actions: ['open', 'search', 'open_space', 'open_page'],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_crunchyroll',
    name: 'Crunchyroll',
    website: 'crunchyroll.com',
    tags: ['streaming', 'anime'],
    actions: ['open', 'search', 'play', 'play_on_tv', 'play_episode_on_tv'],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_datadog',
    name: 'Datadog',
    website: 'datadoghq.com',
    tags: ['observability', 'devops'],
    actions: [
      'open',
      'create_error_rate_dashboard',
      'create_error_rate_dashboard_api',
      'view_dashboards',
      'query_metrics_api',
      'list_api_keys',
      'list_application_keys',
      'open_api_keys',
      'open_application_keys',
      'create_api_key',
      'create_application_key',
      'create_monitor',
      'view_slos',
      'view_alarms',
      'view_alerts',
      'view_monitors',
      'view_logs',
      'view_apm',
      'view_infrastructure',
      'view_incidents',
      'search_logs',
    ],
    actionUrls: {
      create_error_rate_dashboard: 'https://app.datadoghq.com/dashboard/lists',
      create_error_rate_dashboard_api: 'https://app.datadoghq.com/dashboard/lists',
      query_metrics_api: 'https://app.datadoghq.com/metric/explorer',
      list_api_keys: 'https://app.datadoghq.com/organization-settings/api-keys',
      list_application_keys: 'https://app.datadoghq.com/organization-settings/application-keys',
      open_api_keys: 'https://app.datadoghq.com/organization-settings/api-keys',
      open_application_keys: 'https://app.datadoghq.com/organization-settings/application-keys',
      create_api_key: 'https://app.datadoghq.com/organization-settings/api-keys',
      create_application_key: 'https://app.datadoghq.com/organization-settings/application-keys',
      create_monitor: 'https://app.datadoghq.com/monitors/manage',
      view_slos: 'https://app.datadoghq.com/service-management/slo',
      view_alarms: 'https://app.datadoghq.com/monitors/triggered',
      view_dashboards: 'https://app.datadoghq.com/dashboard/lists',
      view_alerts: 'https://app.datadoghq.com/monitors/triggered',
      view_monitors: 'https://app.datadoghq.com/monitors/manage',
      view_logs: 'https://app.datadoghq.com/logs',
      view_apm: 'https://app.datadoghq.com/apm/traces',
      view_infrastructure: 'https://app.datadoghq.com/infrastructure',
      view_incidents: 'https://app.datadoghq.com/incidents',
    },
  }),
  DOORDASH_SKILL_PRESET,
  YELP_SKILL_PRESET,
  UDIO_SKILL_PRESET,
  TADAI_SKILL_PRESET,
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_facebook',
    name: 'Facebook',
    website: 'facebook.com',
    tags: ['social', 'messaging'],
    actions: [
      'open',
      'view_timeline',
      'list_friends',
      'search_people',
      'open_profile',
      'view_messages',
      'send_message',
    ],
    actionUrls: {
      search_people: 'https://www.facebook.com/search/people/?q=<query>',
    },
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_facebook_friends',
    name: 'Facebook Friends',
    website: 'facebook.com',
    tags: ['social', 'friends'],
    actions: ['open', 'list_friends', 'search_friends'],
    actionUrls: {
      list_friends: 'https://www.facebook.com/me/friends',
      search_friends: 'https://www.facebook.com/search/people/?q=<query>',
    },
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_facebook_message',
    name: 'Facebook Message',
    website: 'facebook.com',
    tags: ['social', 'messaging'],
    actions: ['open_profile', 'send_message'],
    actionUrls: {
      open_profile: 'https://www.facebook.com/<exactUserId>',
    },
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_foxnews',
    name: 'Fox News',
    website: 'foxnews.com',
    tags: ['news'],
    actions: ['latest_news', 'get_news_stores', 'get_news_article', 'get_news_articles'],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_gemini',
    name: 'Gemini',
    website: 'gemini.google.com',
    tags: ['ai', 'assistant'],
    actions: [
      'open',
      'check_login',
      'ask',
      'send_chat',
      'generate_image',
      'generate_video',
      'generate_audio',
      'attach_image',
      'upload_image',
      'submit_prompt',
      'check_result',
      'cdp_click_demo',
      'check_status',
      'search_conversations',
      'new_chat',
      'open_settings',
      'google_login_assist',
    ],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_grok',
    name: 'Grok',
    website: 'grok.com',
    tags: ['ai', 'assistant'],
    actions: [
      'open',
      'check_login',
      'ask',
      'send_message',
      'imagine',
      'generate_image',
      'generate_video',
      'upload_image',
      'submit_prompt',
      'check_result',
      'search_conversations',
      'new_chat',
      'open_settings',
      'google_login_assist',
    ],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_jira',
    name: 'Jira',
    website: 'atlassian.com/software/jira',
    tags: ['project', 'issue-tracking'],
    actions: ['open', 'view_projects', 'search_issues', 'open_issue'],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_linear',
    name: 'Linear',
    website: 'linear.app',
    tags: ['project', 'issue-tracking'],
    actions: [
      'open',
      'open_workspace',
      'view_my_issues',
      'search_issues',
      'open_issue',
      'open_project',
    ],
    actionUrls: {
      search_issues: 'https://linear.app/issues?q=<query>',
    },
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_linkedin',
    name: 'LinkedIn',
    website: 'linkedin.com',
    tags: ['social', 'jobs'],
    actions: [
      'open',
      'search',
      'view_feed',
      'view_post',
      'make_post',
      'delete_post',
      'view_messages',
      'send_message',
      'google_login_assist',
    ],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_netflix',
    name: 'Netflix',
    website: 'netflix.com',
    tags: ['streaming'],
    actions: ['open', 'search', 'play', 'always_play', 'stop_always_play'],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_notion',
    name: 'Notion',
    website: 'notion.so',
    tags: ['notes', 'workspace'],
    actions: ['open', 'search', 'open_page', 'new_page', 'google_login_assist'],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_open_evidence',
    name: 'OpenEvidence',
    website: 'openevidence.com',
    tags: ['research', 'medical'],
    actions: ['open', 'search'],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_slack',
    name: 'Slack',
    website: 'slack.com',
    tags: ['chat', 'team'],
    actions: ['open', 'open_workspace', 'open_channel', 'search'],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_smarttv_crunchyroll',
    name: 'Smart TV Crunchyroll',
    website: 'crunchyroll.com',
    tags: ['smart-tv', 'streaming', 'anime'],
    actions: ['discover', 'launch', 'play', 'macro'],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_vercel',
    name: 'Vercel',
    website: 'vercel.com',
    tags: ['hosting', 'dev'],
    actions: [
      'open',
      'new_project',
      'view_projects',
      'view_project',
      'view_deployments',
      'view_domains',
      'deploy',
      'open_link',
    ],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_weather',
    name: 'Weather',
    website: 'weather.com',
    tags: ['forecast'],
    actions: ['open', 'search'],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_wikipedia',
    name: 'Wikipedia',
    website: 'wikipedia.org',
    tags: ['knowledge', 'reference'],
    actions: ['open', 'search'],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_yahoo',
    name: 'Yahoo',
    website: 'yahoo.com',
    tags: ['news', 'finance', 'email'],
    actions: ['open', 'search', 'search_news', 'latest_news'],
    actionUrls: {
      search: 'https://search.yahoo.com/search?p=<query>',
      search_news: 'https://news.search.yahoo.com/search?p=<query>',
      latest_news: 'https://news.yahoo.com',
    },
  }),
];

export const SEED_SKILL_PRESETS: readonly SeedSkillPreset[] = [
  ...CORE_SEED_SKILL_PRESETS,
  ...BASIC_WEBSITE_SEED_SKILLS,
];
