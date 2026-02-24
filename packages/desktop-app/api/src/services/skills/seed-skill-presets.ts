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

  if (action === 'download' || action === 'download_audio') {
    return `Use the download flow: open the target result, trigger Download/Export from page controls, then call p1_browser action="download_file" when a direct URL is known and poll p1_browser action="check_download_progress" until completed.`;
  }

  if (action === 'generate_image' || action === 'imagine') {
    return `Submit one generation prompt in the active tab, wait for render completion, then collect result metadata and downloaded file path when the user asked for file output.`;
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
    return 'Submit the generation job once, wait for completion indicators, and return the generated track metadata.';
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

const CORE_SEED_SKILL_PRESETS: readonly SeedSkillPreset[] = [
  {
    id: 'seed_custom_web_chatgpt',
    name: 'ChatGPT',
    description: 'Seeded ChatGPT actions.',
    kind: 'website',
    website: 'chatgpt.com',
    tags: [
      'chatgpt',
      'ai',
      'image',
      'image-editing',
      'edit',
      'cleanup',
      'remove-background',
      'transparent-png',
      'isolate-subject',
      '3d',
      'image-to-3d',
      'model-prep',
    ],
    content: `Primary ChatGPT workflow recipe.

Use this for text prompts, image generation, image cleanup for 3D pipelines, and account/login routing.

Execution style: prefer one active ChatGPT tab, minimal tool calls, and deterministic checkpoints. Avoid repeated list_tabs/query loops once a valid upload/download path is identified.`,
    actions: [
      {
        id: 'action_open',
        name: 'open',
        description: 'Open ChatGPT workspace',
        content:
          'If already on an interactive ChatGPT tab, reuse it. Otherwise navigate once to https://chatgpt.com and confirm the composer is ready.',
        tags: ['chatgpt', 'open', 'workspace'],
      },
      {
        id: 'action_ask',
        name: 'ask',
        description: 'Send a normal text prompt and capture assistant response',
        content:
          'Type the prompt in the composer, submit, wait for completion, and extract the latest assistant text.',
        tags: ['chatgpt', 'prompt', 'response', 'chat'],
      },
      {
        id: 'action_generate_image',
        name: 'generate_image',
        description: 'Generate an image from text',
        content:
          'Send an image-generation prompt, wait for render completion, and download output.',
        tags: ['chatgpt', 'image', 'generate', 'text-to-image', 'create'],
      },
      {
        id: 'action_edit_image',
        name: 'edit_image',
        description: 'Edit uploaded image with explicit cleanup instructions',
        content:
          'Reuse a single ChatGPT tab. Upload source image once, then send one explicit cleanup prompt: "Remove background and output transparent PNG. Keep only the subject. Remove non-subject accessories/straps/text overlays. Keep full body visible and centered. Normalize to neutral front-facing pose if character/plush/humanoid." After submit, wait for completion and download once. Verify one concrete downloaded file path (latest matching image) and proceed. Avoid repeated tab switching, repeated list_tabs calls, and repeated download-button probing once a valid control is found.',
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
        description: 'Find and optionally open a matching conversation',
        content: 'Search sidebar by query and open first relevant match when needed.',
        tags: ['chatgpt', 'search', 'conversations', 'history'],
      },
      {
        id: 'action_new_chat',
        name: 'new_chat',
        description: 'Start a fresh conversation thread',
        content: 'Use New Chat before prompting when stale context could interfere.',
        tags: ['chatgpt', 'new_chat', 'reset-context'],
      },
      {
        id: 'action_open_settings',
        name: 'open_settings',
        description: 'Open ChatGPT account settings',
        content: 'Navigate profile menu and open settings/preferences UI.',
        tags: ['chatgpt', 'settings', 'preferences', 'account'],
      },
      {
        id: 'action_google_login_assist',
        name: 'google_login_assist',
        description: 'Assist Google sign-in return flow for ChatGPT',
        content:
          'Open Google Account Chooser with continue URL back to chatgpt.com and guide user through final auth steps.',
        tags: ['chatgpt', 'google', 'oauth', 'login', 'signin', 'auth'],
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
    actions: ['open', 'latest_news'],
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
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_doordash',
    name: 'DoorDash',
    website: 'doordash.com',
    tags: ['delivery', 'food'],
    actions: ['open', 'find_food'],
  }),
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
    actions: ['open', 'latest_news'],
  }),
  createBasicWebsiteSeedSkill({
    id: 'seed_custom_web_gemini',
    name: 'Gemini',
    website: 'gemini.google.com',
    tags: ['ai', 'assistant'],
    actions: [
      'open',
      'ask',
      'send_chat',
      'generate_image',
      'attach_image',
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
      'ask',
      'imagine',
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
    id: 'seed_custom_web_suno',
    name: 'Suno',
    website: 'suno.com',
    tags: ['music', 'ai'],
    actions: [
      'open',
      'generate_song',
      'generate_from_audio',
      'extend_song',
      'remix_song',
      'edit_song',
      'list_songs',
      'play_song',
      'download_audio',
      'google_login_assist',
    ],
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
