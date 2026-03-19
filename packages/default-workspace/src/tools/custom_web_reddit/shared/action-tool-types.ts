// Auto-generated from tool spec.openapi.json files. Do not edit manually.

// Run: node --experimental-strip-types scripts/generate-action-tool-types.ts

export interface AmazonToolInput {
  /** Action to perform on Amazon. */
  action: 'open' | 'search' | 'view_cart' | 'track_orders' | 'view_deals' | 'view_lists';
  /** Query string for search actions. */
  query?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface AmazonToolOutput {
  success?: boolean;
  action?: string;
  query?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  error?: string;
}

export interface BlockchainExplorerInput {
  /** Action: get_transactions (scrape tx list) or get_address_info (balance/summary). */
  action: 'get_transactions' | 'get_address_info';
  /** Wallet address (BTC or ETH format). */
  address: string;
  /** Blockchain: btc or eth (default: eth). */
  chain?: 'btc' | 'eth';
  /** Max transactions to return (default: 10). */
  limit?: number;
  /** Reuse existing browser window. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Keep browser open after scraping (default: false). */
  keepOpen?: boolean;
}

export interface BlockchainExplorerOutput {
  success?: boolean;
  action?: string;
  address?: string;
  chain?: string;
  /** Wallet balance (human-readable). */
  balance?: string;
  transactions?: ExplorerTransaction[];
  total?: number;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  explorerUrl?: string;
  error?: string;
}

export interface ExplorerTransaction {
  hash?: string;
  from?: string;
  to?: string;
  value?: string;
  status?: string;
  time?: string;
  fee?: string;
  block?: string;
}

export interface ChatgptToolInput {
  /** Action to perform on ChatGPT. */
  action:
    | 'open'
    | 'check_login'
    | 'ask'
    | 'send'
    | 'type_message'
    | 'attach_file'
    | 'generate_image'
    | 'edit_image'
    | 'check_result'
    | 'search_conversations'
    | 'new_chat'
    | 'open_settings'
    | 'google_login_assist'
    | 'list_google_accounts';
  /** Prompt to send for ask/send/type_message/generate_image/edit_image actions. If a reference image is provided, generate_image and edit_image both use the image-editing flow. For image-to-3D prep, include explicit instructions to remove background (transparent PNG), isolate only the subject, remove non-subject accessories (e.g., lanyards/straps), keep full body visible and centered, and normalize to a neutral front-facing T-pose-like stance when applicable. */
  prompt?: string;
  /** Absolute file path to an image to upload for attach_file/send/generate_image/edit_image. Optional when resuming an in-progress edit in the same ChatGPT Images session. */
  imageFilePath?: string;
  /** Optional list of absolute file paths to reference images. The first usable path is treated the same as imageFilePath. */
  referenceImagePaths?: string[];
  /** Conversation name query for search_conversations. */
  query?: string;
  /** Open the first matching conversation after search. */
  openFirst?: boolean;
  /** For google_login_assist/list_google_accounts: where Google should return after account selection. Defaults to https://chatgpt.com. */
  continueUrl?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Max time to wait for image output in the chat after sending the prompt. */
  resultWaitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface ChatgptToolOutput {
  success?: boolean;
  action?: string;
  prompt?: string;
  query?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  /** Screenshot path captured after generating/editing an image. */
  resultScreenshotPath?: string;
  /** Extracted image URLs from the page (best-effort). */
  imageUrls?: string[];
  /** If an image was generated/edited, the downloaded file path saved to the session downloads folder (best-effort). */
  downloadedImagePath?: string;
  /** How the image was downloaded (best-effort). */
  downloadedImageSource?: string;
  /** Extracted assistant text from the latest response (best-effort). */
  assistantText?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: Record<string, string>;
  error?: string;
}

export interface ClaudeToolInput {
  /** Action to perform on Claude. */
  action:
    | 'open'
    | 'ask'
    | 'search_conversations'
    | 'new_chat'
    | 'open_settings'
    | 'google_login_assist';
  /** Prompt to send for ask action. */
  prompt?: string;
  /** Conversation name query for search_conversations. */
  query?: string;
  /** Open the first matching conversation after search. */
  openFirst?: boolean;
  /** For google_login_assist: where Google should return after account selection. Defaults to https://claude.ai. */
  continueUrl?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface ClaudeToolOutput {
  success?: boolean;
  action?: string;
  prompt?: string;
  query?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: Record<string, string>;
  error?: string;
}

export interface CloudflareToolInput {
  /** Action to perform on Cloudflare. */
  action:
    | 'open'
    | 'view_domains'
    | 'register_domain'
    | 'view_dns'
    | 'view_waf'
    | 'view_firewall_rules'
    | 'view_analytics'
    | 'view_security_analytics'
    | 'view_ssl'
    | 'view_workers'
    | 'view_pages'
    | 'view_r2'
    | 'view_zero_trust';
  /** Cloudflare account ID. Required for account-scoped actions. If omitted, navigates to the dashboard home. */
  accountId?: string;
  /** Domain name for domain-specific actions (e.g. 'example.com'). Required for view_dns, view_waf, view_firewall_rules, view_analytics, view_security_analytics, view_ssl, and register_domain. */
  domain?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface CloudflareToolOutput {
  success?: boolean;
  action?: string;
  accountId?: string;
  domain?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  error?: string;
}

export interface CnnToolInput {
  /** Action to perform on CNN. */
  action: 'open' | 'latest_news';
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface CnnToolOutput {
  success?: boolean;
  action?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: Record<string, string>;
  error?: string;
}

export interface ConfluenceToolInput {
  /** Action to perform on Confluence. */
  action: 'open' | 'search' | 'open_space' | 'open_page';
  /** Base Confluence site URL (e.g. https://yourcompany.atlassian.net). */
  siteUrl?: string;
  /** Search query for Confluence content. */
  query?: string;
  /** Space key for open_space action. */
  spaceKey?: string;
  /** Page ID for open_page action. */
  pageId?: string;
  /** Optional path slug for open_page action. */
  pagePath?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface ConfluenceToolOutput {
  success?: boolean;
  action?: string;
  siteUrl?: string;
  query?: string;
  spaceKey?: string;
  pageId?: string;
  pagePath?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  error?: string;
}

export interface CrunchyrollToolInput {
  /** Action to perform on Crunchyroll. */
  action: 'open' | 'search' | 'play' | 'play_on_tv' | 'play_episode_on_tv';
  /** Query string for search/play actions. */
  query?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
  /** Device id from p1_tv (Android TV or Roku). */
  tvDeviceId?: string;
  /** Roku channel id for Crunchyroll (default: 2595). */
  tvAppId?: string;
  /** Crunchyroll content ID for deep-linking on Roku. */
  tvContentId?: string;
  /** Deep-link media type (episode, series). Default: episode. */
  tvMediaType?: string;
  /** Episode number to play on TV (default: 5). */
  episodeNumber?: number;
  /** Season number to play on TV (default: 1). */
  seasonNumber?: number;
  /** Wait time between TV automation steps. */
  tvWaitMs?: number;
}

export interface CrunchyrollToolOutput {
  success?: boolean;
  action?: string;
  query?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: Record<string, string>;
  tvDeviceId?: string;
  tvContentId?: string;
  tvMediaType?: string;
  tvEpisodeNumber?: number;
  tvSeasonNumber?: number;
  steps?: string[];
  error?: string;
}

export interface DatadogToolInput {
  /** Action to perform on Datadog. */
  action:
    | 'open'
    | 'open_url'
    | 'view_dashboards'
    | 'view_error_metrics'
    | 'view_create_chat_metrics'
    | 'create_error_rate_dashboard'
    | 'create_error_rate_dashboard_api'
    | 'query_metrics_api'
    | 'list_api_keys'
    | 'list_application_keys'
    | 'create_monitor'
    | 'view_slos'
    | 'view_alarms'
    | 'open_api_keys'
    | 'open_application_keys'
    | 'create_api_key'
    | 'create_application_key'
    | 'view_alerts'
    | 'view_monitors'
    | 'view_logs'
    | 'view_apm'
    | 'view_infrastructure'
    | 'view_incidents'
    | 'search_logs';
  /** Datadog log query syntax for search_logs action. Examples: 'status:error service:web-app', '@user_id:12345 status:error', 'service:api @http.status_code:>=500'. */
  query?: string;
  /** Datadog app URL to open for open_url action. Must use app.datadoghq.com (or Datadog EU/Gov hosts). */
  url?: string;
  /** Optional Datadog site base URL for region routing (for example https://us5.datadoghq.com). Region strategy: explicit siteUrl first, then infer from open Datadog tabs, then browser history, then active Datadog window origin, then fallback to app.datadoghq.com. */
  siteUrl?: string;
  /** Dashboard title override for create_error_rate_dashboard action. */
  title?: string;
  /** Datadog metrics query expression for query_metrics_api action. */
  metricQuery?: string;
  /** Datadog monitor ID to open when viewing a monitor. */
  monitorId?: string;
  /** Start of query window in seconds ago for query_metrics_api (default 3600). */
  fromSecondsAgo?: number;
  /** End of query window in seconds ago for query_metrics_api (default 0 = now). */
  toSecondsAgo?: number;
  /** Display name for create_api_key action. */
  apiKeyName?: string;
  /** Display name for create_application_key action. */
  applicationKeyName?: string;
  /** Optional Datadog app-key scopes for create_application_key. */
  keyScopes?: string[];
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface DatadogToolOutput {
  success?: boolean;
  action?: string;
  query?: string;
  url?: string;
  title?: string;
  windowId?: string;
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: Record<string, string>;
  debugHint?: string;
  needsUserAction?: boolean;
  reason?: string;
  ready?: boolean;
  error?: string;
}

export interface DoordashToolInput {
  /** Action to perform on DoorDash. */
  action: 'open' | 'find_food' | 'make_cart';
  /** Food query for find_food or make_cart actions. */
  query?: string;
  /** Optional preferred restaurant name for make_cart. */
  restaurantName?: string;
  /** Optional specific DoorDash restaurant URL for make_cart. */
  restaurantUrl?: string;
  /** Suggested item names to include in the non-ordering checklist. */
  items?: string[];
  /** Maximum checklist items to return for make_cart. */
  maxItems?: number;
  /** Results page to return (1-based). */
  page?: number;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface DoordashToolOutput {
  success?: boolean;
  action?: string;
  query?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: {
    page?: number;
    restaurants?: {
      title?: string;
      url?: string;
      rating?: number;
      price?: string;
      deliveryTime?: string;
    }[];
    restaurant?: {
      title?: string;
      url?: string;
      imageUrl?: string;
    };
    loginState?: 'signed_in' | 'signed_out' | 'unknown';
    mode?: 'checklist_only' | 'top_dishes_only';
    menuItems?: {
      name?: string;
      price?: string;
    }[];
    topDishes?: string[];
    cartChecklist?: {
      name?: string;
      selected?: boolean;
      source?: string;
    }[];
    note?: string;
  };
  error?: string;
}

export interface FacebookToolInput {
  /** Action to perform on Facebook. */
  action:
    | 'open'
    | 'view_timeline'
    | 'list_friends'
    | 'search_people'
    | 'open_profile'
    | 'view_messages'
    | 'send_message';
  /** Query string for search_people action. */
  query?: string;
  /** Recipient/person display name for open_profile/send_message actions. */
  recipientName?: string;
  /** Facebook profile URL to open or message. */
  recipientProfileUrl?: string;
  /** Facebook thread URL for direct messaging thread navigation. */
  threadUrl?: string;
  /** Message text for send_message action. */
  messageText?: string;
  /** When open_profile uses recipientName search, click the first matching profile result. */
  openFirstProfile?: boolean;
  /** Maximum number of friend/search/message rows to return. */
  maxResults?: number;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface FacebookToolOutput {
  success?: boolean;
  action?: string;
  query?: string;
  recipientName?: string;
  recipientProfileUrl?: string;
  threadUrl?: string;
  messageText?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: Record<string, string>;
  error?: string;
}

export interface FacebookFriendsInput {
  /** Action to perform. */
  action: 'open' | 'list_friends' | 'search_friends';
  /** Search text for search_friends action. */
  query?: string;
  /** Maximum number of people to return. */
  maxResults?: number;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface FacebookFriend {
  name: string;
  profileUrl: string;
  userId?: string;
}

export interface FacebookFriendsOutput {
  success?: boolean;
  action?: string;
  query?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: {
    people?: FacebookFriend[];
    count?: number;
  };
  error?: string;
}

export interface FacebookMessageInput {
  /** Action to perform. */
  action: 'open_profile' | 'send_message';
  /** Exact Facebook user ID/path segment. Preferred over searchQuery when both are provided. */
  exactUserId?: string;
  /** Exact Facebook profile URL. */
  profileUrl?: string;
  /** Name/search text when exactUserId is not available. */
  searchQuery?: string;
  /** Message text for send_message action. */
  messageText?: string;
  /** Dedicated Facebook tab window ID. Required for send_message; obtain it from open_profile. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface FacebookMessageOutput {
  success?: boolean;
  action?: string;
  exactUserId?: string;
  profileUrl?: string;
  searchQuery?: string;
  messageText?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: Record<string, string>;
  error?: string;
}

export interface FoxnewsToolInput {
  /** Action to perform on Fox News. */
  action: 'open' | 'latest_news';
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface FoxnewsToolOutput {
  success?: boolean;
  action?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: Record<string, string>;
  error?: string;
}

export interface GeminiToolInput {
  /** Action to perform on Gemini. */
  action:
    | 'open'
    | 'check_login'
    | 'ask'
    | 'send_chat'
    | 'generate_image'
    | 'generate_video'
    | 'generate_audio'
    | 'attach_image'
    | 'check_result'
    | 'upload_image'
    | 'submit_prompt'
    | 'cdp_click_demo'
    | 'check_status'
    | 'search_conversations'
    | 'new_chat'
    | 'open_settings'
    | 'google_login_assist';
  /** Prompt to send for ask/send_chat/generate_image/generate_video/generate_audio/attach_image/submit_prompt actions. */
  prompt?: string;
  /** Path to media file (image or video) to attach (for attach_image/upload_image actions). */
  imagePath?: string;
  /** Alias for imagePath. Use this for image/video edit workflows. */
  filePath?: string;
  /** Alias for imagePath. Use this for image/video edit workflows. */
  mediaPath?: string;
  /** Conversation name query for search_conversations. */
  query?: string;
  /** Open the first matching conversation after search. */
  openFirst?: boolean;
  /** For google_login_assist: where Google should return after account selection. Defaults to https://gemini.google.com/app. */
  continueUrl?: string;
  /** Wait for and capture the AI response/media (for send_chat and media-generation actions). Default false for best-effort submit-first flows; use check_status/check_result to poll periodically. */
  waitForResponse?: boolean;
  /** Alias for waitForResponse. */
  waitForCompletion?: boolean;
  /** For send_chat without prompt: submit whatever text is already in the Gemini composer. */
  submitOnly?: boolean;
  /** When true, prefer p1_browser click/type_text (CDP/extension path) over execute_javascript for sending prompts. */
  useBrowserActions?: boolean;
  /** Timeout in milliseconds when waiting for AI response/media (default: 15000). */
  responseTimeoutMs?: number;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface GeminiToolOutput {
  success?: boolean;
  action?: string;
  prompt?: string;
  query?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  /** Action-specific result data. */
  data?: Record<string, unknown> & {
    /** Whether the prompt was successfully sent. */
    sent?: boolean;
    /** Method used to send (button or enter). */
    method?: string;
    /** Whether Gemini is still generating a response (for check_status). */
    loading?: boolean;
    /** The AI response text (when waitForResponse is true). */
    response?: string;
    /** Generated image URLs (for generate_image action). */
    images?: string[];
    /** Generated video URLs (for generate_video action). */
    videos?: string[];
    /** Generated audio URLs (for generate_audio action). */
    audio?: string[];
    /** Search query (for search_conversations). */
    query?: string;
    /** Number of matches found. */
    count?: number;
    matches?: {
      title?: string;
      href?: string;
    }[];
    /** Whether a conversation was opened. */
    opened?: boolean;
  };
  error?: string;
}

export interface GmailToolInput {
  /** Action to perform in Gmail. */
  action:
    | 'open'
    | 'open_inbox'
    | 'open_sent'
    | 'open_drafts'
    | 'open_starred'
    | 'compose'
    | 'compose_email'
    | 'send_email'
    | 'attach_file'
    | 'list_messages'
    | 'search'
    | 'search_messages'
    | 'read_thread'
    | 'draft_reply'
    | 'switch_account'
    | 'google_login_assist';
  /** Search query for search/search_messages/read_thread actions. */
  query?: string;
  /** Recipient string. Supports comma/semicolon-separated addresses. Prefer full email addresses for reliability. */
  to?: string;
  /** Single recipient alias. Prefer a full email address. */
  recipient?: string;
  /** Explicit recipient list. Prefer full email addresses. */
  recipients?: string[];
  /** Email subject for compose/send actions. */
  subject?: string;
  /** Email body for compose/send actions. */
  body?: string;
  /** Attachment file path for attach_file/send_email. */
  filePath?: string;
  /** Attachment file paths for attach_file/send_email. */
  filePaths?: string[];
  /** For google_login_assist: URL to continue to after account selection. */
  continueUrl?: string;
  /** Google account index (0 = primary, 1 = secondary). */
  accountIndex?: number;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface GmailToolOutput {
  success?: boolean;
  action?: string;
  query?: string;
  accountIndex?: number;
  url?: string;
  title?: string;
  windowId?: string;
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: Record<string, string>;
  debugHint?: string;
  error?: string;
}

export interface GoogleToolInput {
  /** Action to perform on Google. */
  action:
    | 'open'
    | 'search'
    | 'search_images'
    | 'search_news'
    | 'latest_news'
    | 'search_maps'
    | 'open_gmail'
    | 'open_calendar'
    | 'switch_account'
    | 'google_login_assist'
    | 'click_continue_with_google';
  /** Query string for search actions. */
  query?: string;
  /** For google_login_assist: where Google should return after account selection. Defaults to https://www.google.com. */
  continueUrl?: string;
  /** Reuse an existing browser window ID. Required for click_continue_with_google. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface GoogleToolOutput {
  success?: boolean;
  action?: string;
  query?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: Record<string, string>;
  error?: string;
}

export interface GoogleAnalyticsToolInput {
  /** Required. Must be exactly "ask". If action is omitted or set to another value (for example "ask_advisor"), the tool invocation fails. This action is query-only and does not mutate Analytics resources. */
  action: 'ask';
  /** Required. User question sent directly to Analytics Advisor. Always prefer GA4 terminology over vague business wording: event_name, event count, dimensions, and explicit date range. For non-standard metrics, ask Advisor to identify the relevant GA4 event_name values first, then return total number of events and a breakdown by event_name. Example: "Identify event_name values representing agent launches, then report number of events in the last 24 hours broken down by event_name." */
  query?: string;
  /** Backward-compatible alias for query. If both query and prompt are provided, query is used. */
  prompt?: string;
  /** GA4 property ID (with or without leading 'p'). */
  propertyId?: string;
  /** Existing browser window ID to reuse. Strongly recommended for retries/follow-ups so polling stays on the same tab. If omitted, the tool may navigate in a different or newly opened Analytics tab. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after page navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface GoogleAnalyticsToolOutput {
  success?: boolean;
  action?: string;
  query?: string;
  propertyId?: string;
  url?: string;
  title?: string;
  windowId?: string;
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: GoogleAnalyticsViewSummary;
  data?: GoogleAnalyticsAskResult;
  debugHint?: string;
  error?: string;
}

export interface GoogleAnalyticsViewSummary {
  indexPath?: string;
  indexUri?: string;
  windowId?: string;
}

export interface GoogleAnalyticsAskResult {
  advisorOpened?: boolean;
  querySubmitted?: boolean;
  advisorQuery?: string;
  responseFound?: boolean;
  responseText?: string;
  openMethod?: string;
  inputMethod?: string;
  submitMethod?: string;
  responseMethod?: string;
  reason?: string;
}

export interface GoogleCalendarToolInput {
  /** Action to perform on Google Calendar. */
  action:
    | 'open'
    | 'view_day'
    | 'view_week'
    | 'view_month'
    | 'search_events'
    | 'create_event'
    | 'switch_account';
  /** Search query for search_events action. */
  query?: string;
  /** For create_event: event title to type into the editor. */
  title?: string;
  /** For create_event: event description/notes text. */
  description?: string;
  /** For create_event: guest email addresses to add. Prefer real email addresses (allen@aglit.ai) over contact names for reliability. */
  guestEmails?: string[];
  /** For create_event: comma/semicolon-separated guest list alias. Prefer guestEmails with full email addresses for better reliability. */
  guests?: string;
  /** For create_event: click Add Google Meet and verify meet links before save. */
  addGoogleMeet?: boolean;
  /** For create_event: attempt to add a Google Drive attachment via picker heuristics. */
  addDriveAttachment?: boolean;
  /** For create_event: click Save after automation steps. Defaults to true when create fields are provided. */
  saveEvent?: boolean;
  /** For create_event with guests: click Send in invite dialog when shown. */
  sendInvites?: boolean;
  /** Google account index (0 = primary, 1 = secondary, etc.). */
  accountIndex?: number;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface GoogleCalendarToolOutput {
  success?: boolean;
  action?: string;
  query?: string;
  accountIndex?: number;
  url?: string;
  title?: string;
  windowId?: string;
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  /** Structured action diagnostics and logs (including create_event step-by-step status). */
  data?: Record<string, string>;
  debugHint?: string;
  error?: string;
}

export interface SearchConsoleToolInput {
  /** Action to perform in Google Search Console. */
  action: 'open' | 'open_sitemaps' | 'submit_sitemap' | 'inspect_url';
  /** Search Console property identifier, e.g. https://aglit.ai/ or sc-domain:aglit.ai. Required for open_sitemaps, submit_sitemap, and inspect_url. */
  propertyUrl?: string;
  /** Sitemap path or URL to submit (e.g. sitemap.xml or https://aglit.ai/sitemap.xml). Required for submit_sitemap. */
  sitemapUrl?: string;
  /** Page URL to inspect in Search Console. Required for inspect_url. */
  inspectionUrl?: string;
  /** For submit_sitemap: fill and validate controls without clicking submit. */
  dryRun?: boolean;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation before attempting page interactions. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface SearchConsoleToolOutput {
  success?: boolean;
  action?: string;
  propertyUrl?: string;
  sitemapUrl?: string;
  inspectionUrl?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  statusText?: string;
  submissionAttempted?: boolean;
  submissionConfirmed?: boolean;
  loginRequired?: boolean;
  dryRun?: boolean;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: Record<string, string>;
  error?: string;
}

export interface GoogleSheetsGeminiToolInput {
  /** Action to perform. */
  action:
    | 'open'
    | 'open_sheet'
    | 'enable_gemini'
    | 'update_sheet'
    | 'append_rows'
    | 'insert_rows'
    | 'delete_rows'
    | 'create_chart'
    | 'open_gemini'
    | 'switch_account'
    | 'ask_gemini'
    | 'format_sheet'
    | 'analyze_sheet'
    | 'modify_sheet';
  /** Spreadsheet task request to send to Gemini. Required for ask_gemini, format_sheet, and modify_sheet. `request` is accepted as an alias. */
  prompt?: string;
  /** Google Sheet URL to target. If omitted, the tool resolves the URL from sheetWindowId/sheetTabId/windowId/tabId. */
  sheetUrl?: string;
  /** For Gemini actions, open the sheet before asking Gemini (default: true). */
  openSheetFirst?: boolean;
  /** Wait for Gemini response when proxying prompts (default: true). */
  waitForResponse?: boolean;
  /** Timeout for Gemini response wait in milliseconds. */
  responseTimeoutMs?: number;
  /** Pass-through flag for custom_web_gemini to use browser action APIs for input. */
  useBrowserActions?: boolean;
  /** For modify_sheet, try Gemini first when true (default: true). Set false to force direct structured updates when direct edit fields are present. */
  preferGemini?: boolean;
  /** For modify_sheet, when Gemini is unavailable, fall back to direct structured updates if update fields are provided (default: true). */
  fallbackToDirectEdit?: boolean;
  /** Direct-edit mode for action=update_sheet, or as a fallback plan for action=modify_sheet. */
  updateMode?: 'set_cell' | 'set_range' | 'clear_range';
  /** A1 range target for direct edits (examples: "A1", "B2:D8", "'Sheet 1'!A1:C3"). */
  targetRange?: string;
  /** 2D values for updateMode=set_range. Each inner array is one row. */
  rows?: string | number | boolean | string[][];
  /** Cell value for updateMode=set_cell. */
  value?: string | number | boolean | string;
  /** 1-based row index target for insert_rows and delete_rows. */
  rowIndex?: number;
  /** Number of rows for insert_rows/delete_rows (default: 1). */
  rowCount?: number;
  /** For insert_rows, whether to insert above or below rowIndex (default: below). */
  insertPosition?: 'above' | 'below';
  /** For append_rows, anchor cell to jump to data bottom before appending (default: A1). */
  appendAnchorCell?: string;
  /** Optional chart type hint for create_chart metadata. */
  chartType?: string;
  /** Optional chart title hint for create_chart metadata. */
  chartTitle?: string;
  /** Optional placement hint for create_chart metadata. */
  chartPlacement?: 'current_sheet' | 'new_sheet';
  /** Reuse an existing browser window ID for the sheet tab. */
  sheetWindowId?: string;
  /** Alias for sheetWindowId when callers track browser targets by tab ID. */
  sheetTabId?: string;
  /** Reuse an existing browser window ID for Gemini. */
  geminiWindowId?: string;
  /** Fallback window ID alias (applies to sheet window). */
  windowId?: string;
  /** Fallback tab ID alias (applies to sheet window). */
  tabId?: string;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface GoogleSheetsGeminiToolOutput {
  success?: boolean;
  action?: string;
  prompt?: string;
  geminiPrompt?: string;
  sheetUrl?: string;
  sheetWindowId?: string;
  geminiWindowId?: string;
  url?: string;
  title?: string;
  windowId?: string;
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  /** Action-specific result data. */
  data?: Record<string, unknown> & {
    sent?: boolean;
    method?: string;
    response?: string;
  };
  error?: string;
}

export interface GrokToolInput {
  /** Action to perform on Grok. */
  action:
    | 'open'
    | 'check_login'
    | 'ask'
    | 'send_message'
    | 'imagine'
    | 'generate_image'
    | 'generate_video'
    | 'check_result'
    | 'upload_image'
    | 'submit_prompt'
    | 'search_conversations'
    | 'new_chat'
    | 'open_settings'
    | 'google_login_assist'
    | 'list_google_accounts'
    | 'sign_in_assist';
  /** For sign_in_assist: login flow preference. auto tries Google first, then username/password form. */
  signInMethod?: 'google' | 'password' | 'auto';
  /** For sign_in_assist password mode: username or email to prefill. */
  usernameOrEmail?: string;
  /** Alias for usernameOrEmail. */
  email?: string;
  /** Alias for usernameOrEmail. */
  username?: string;
  /** For sign_in_assist password mode: password to prefill. */
  password?: string;
  /** For sign_in_assist password mode: click/submit the sign-in form after prefilling. Defaults to true. */
  submitSignIn?: boolean;
  /** Prompt to send for ask/send_message/imagine/generate_image/generate_video/submit_prompt actions. The input field `message` is also accepted as an alias. */
  prompt?: string;
  /** For action=imagine/generate_image/generate_video, which kind of media to generate. Use imagineType=video for animated output. */
  imagineType?: 'image' | 'video';
  /** For action=imagine, how long to wait for the generated media to appear. Defaults to 60000 for image and 120000 for video. */
  generationTimeoutMs?: number;
  /** For action=imagine, download the generated media into the session downloads folder (best-effort). Defaults to true. */
  downloadResult?: boolean;
  /** For action=imagine, max time to wait for the generated media download (ms). Defaults to min(generationTimeoutMs, 90000) for image and min(generationTimeoutMs, 120000) for video. */
  downloadResultTimeoutMs?: number;
  /** For action=imagine + imagineType=video, automatically play the downloaded video in the UI (emits play_media). Defaults to true. */
  autoPlayResult?: boolean;
  /** For action=imagine/upload_image, optional start image URL to upload. Use this for photo-based image-to-image or image-to-video generations. */
  startImageUrl?: string;
  /** For action=imagine/upload_image, optional absolute file path to upload as the start image. For photo-based video generation, pass this together with imagineType=video. */
  startImageFilePath?: string;
  /** For google_login_assist/list_google_accounts/sign_in_assist: where Google should return after account selection. Defaults to https://grok.com. */
  continueUrl?: string;
  /** Conversation name query for search_conversations. */
  query?: string;
  /** Open the first matching conversation after search. */
  openFirst?: boolean;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Managed browser profile ID to use for the session. */
  browserProfileId?: string;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface GrokToolOutput {
  success?: boolean;
  action?: string;
  prompt?: string;
  query?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: Record<string, string>;
  error?: string;
}

export interface JiraToolInput {
  /** Action to perform on Jira. */
  action: 'open' | 'view_projects' | 'search_issues' | 'open_issue';
  /** Base Jira site URL (e.g. https://yourcompany.atlassian.net). */
  siteUrl?: string;
  /** JQL query for searching issues. */
  query?: string;
  /** Issue key (e.g. PROJ-123) for open_issue action. */
  issueKey?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface JiraToolOutput {
  success?: boolean;
  action?: string;
  siteUrl?: string;
  query?: string;
  issueKey?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  error?: string;
}

export interface LinearToolInput {
  /** Action to perform on Linear. */
  action:
    | 'open'
    | 'open_workspace'
    | 'view_my_issues'
    | 'search_issues'
    | 'open_issue'
    | 'open_project';
  /** Linear workspace slug for workspace-specific actions. */
  workspaceSlug?: string;
  /** Search query for searching issues. */
  query?: string;
  /** Issue identifier for open_issue action. */
  issueId?: string;
  /** Project identifier for open_project action. */
  projectId?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface LinearToolOutput {
  success?: boolean;
  action?: string;
  workspaceSlug?: string;
  query?: string;
  issueId?: string;
  projectId?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  error?: string;
}

export interface LinkedinToolInput {
  /** Action to perform on LinkedIn. */
  action:
    | 'open'
    | 'search'
    | 'view_feed'
    | 'view_post'
    | 'make_post'
    | 'delete_post'
    | 'view_messages'
    | 'send_message'
    | 'google_login_assist';
  /** Query string for search actions. */
  query?: string;
  /** Text for new LinkedIn posts. */
  postText?: string;
  /** LinkedIn post URL for view/delete actions. */
  postUrl?: string;
  /** LinkedIn post activity ID (digits). */
  postId?: string;
  /** LinkedIn post URN (urn:li:activity:...). */
  postUrn?: string;
  /** Message text for LinkedIn messaging. */
  messageText?: string;
  /** Recipient profile URL for sending messages. */
  recipientProfileUrl?: string;
  /** LinkedIn messaging thread URL. */
  threadUrl?: string;
  /** For google_login_assist: where Google should return after account selection. Defaults to https://www.linkedin.com. */
  continueUrl?: string;
  /** Confirm deletion prompt when removing a post. */
  confirmDelete?: boolean;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface LinkedinToolOutput {
  success?: boolean;
  action?: string;
  query?: string;
  postText?: string;
  postUrl?: string;
  postId?: string;
  postUrn?: string;
  messageText?: string;
  recipientProfileUrl?: string;
  threadUrl?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: Record<string, string>;
  error?: string;
}

export interface MeridianToolInput {
  /** Action to perform on Meridian AI. */
  action: 'open' | 'login' | 'download';
  /** Email address for login. */
  email?: string;
  /** Password for login. */
  password?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation or submit. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface MeridianToolOutput {
  success?: boolean;
  action?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: MeridianViewSummary;
  automation?: MeridianAutomationTrace;
  /** Whether the download was successfully initiated. */
  downloadStarted?: boolean;
  /** Whether login was successful. */
  loggedIn?: boolean;
  error?: string;
}

export interface MeridianViewSummary {
  indexPath?: string;
  indexUri?: string;
  windowId?: string;
}

export interface MeridianAutomationTrace {
  /** Primary automation path: vision, js-focus, or js-submit. */
  method?: string;
  usedVision?: boolean;
  usedJsFocus?: boolean;
  usedJsSubmit?: boolean;
  notes?: string;
}

export interface MeshyWebToolInput {
  /** Action to perform on Meshy. */
  action:
    | 'open'
    | 'login'
    | 'google_login_assist'
    | 'open_asset'
    | 'create_3d_from_text'
    | 'create_3d_from_image'
    | 'texture_with_images'
    | 'list_assets'
    | 'download_asset'
    | 'download_all_assets'
    | 'rig_humanoid';
  /** Prompt/description for create_3d_from_text, create_3d_from_image, or texture_with_images. */
  prompt?: string;
  /** For create_3d_from_image: absolute path to the source image to upload. */
  imageFilePath?: string;
  /** For create_3d_from_image: image URL to download into the session and upload. */
  imageUrl?: string;
  /** For texture_with_images: absolute paths to one or more style/texture reference images to upload. */
  textureImageFilePaths?: string[];
  /** For texture_with_images: one or more image URLs to download into the session and upload. */
  textureImageUrls?: string[];
  /** For open_asset/texture_with_images/download_asset/rig_humanoid: Meshy asset/task URL to open first. If omitted (where allowed), the tool operates on the currently-open Meshy tab/windowId. */
  assetUrl?: string;
  /** Optional explicit Meshy task ID for open_asset/texture_with_images/download_asset/rig_humanoid. If provided, the tool resolves it to https://app.meshy.ai/task/<taskId>. */
  taskId?: string;
  /** Preferred format to download (default: glb). Note: STL is geometry-only (no textures). Prefer GLB for colored/textured models. */
  format?: 'glb' | 'fbx' | 'obj' | 'stl' | 'usdz' | 'any';
  /** For download_asset: also try to download texture image files when links are discoverable in the UI. */
  downloadTextures?: boolean;
  /** For download_all_assets: max number of assets to download (from currently-visible library grid after scrolling). */
  limit?: number;
  /** For download_all_assets: how many times to scroll the assets page to load more items before downloading. */
  scrollPages?: number;
  /** For download_all_assets: if openInAvatar=true, spawn up to this many downloaded models into the Avatar scene. */
  openCount?: number;
  /** For create/texture/rig actions: 'await' waits for the task to finish and exports to be available, then downloads the result. 'start' only kicks off the job and returns quickly with a task URL. */
  mode?: 'await' | 'start';
  /** For create_3d_from_text/create_3d_from_image/texture_with_images: max wait for result. */
  maxWaitMs?: number;
  /** For create_3d_from_text/create_3d_from_image/texture_with_images: polling interval. */
  pollIntervalMs?: number;
  /** If true: after obtaining an export URL, spawn the model in the in-app Avatar scene (best effort). */
  openInAvatar?: boolean;
  /** Custom tool execution timeout override (ms). Use when you want to await long Meshy generations. */
  timeoutMs?: number;
  /** Explicit browser window ID override. If omitted, Meshy uses a dedicated automation window to avoid interfering with user browsing tabs. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** If true (and windowId is omitted), reuse the previously saved Meshy window for this chat session. Default false keeps Meshy isolated from user tabs. */
  reuseWindowId?: boolean;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface MeshyWebToolOutput {
  success: boolean;
  action: string;
  prompt?: string;
  assetUrl?: string;
  taskId?: string;
  taskUrl?: string;
  sourceTaskId?: string;
  taskResolution?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  /** Action-specific payload (asset list, discovered download links, downloaded file paths). */
  data?: Record<string, string>;
  error?: string;
}

export interface NetflixToolInput {
  /** Action to perform on Netflix. Use 'always_play' for continuous playback on ADB devices (Android TV). */
  action: 'open' | 'search' | 'play' | 'always_play' | 'stop_always_play';
  /** Query string for search/play/always_play actions. */
  query?: string;
  /** ADB device ID for Android TV playback (e.g., '192.168.1.100:5555'). If provided, uses ADB-based continuous playback instead of browser. */
  deviceId?: string;
  /** Monitor ID returned by always_play. Required for stop_always_play action. */
  monitorId?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface NetflixToolOutput {
  success?: boolean;
  action?: string;
  query?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: Record<string, string>;
  error?: string;
  /** Monitor ID for continuous playback. Use with stop_always_play to stop. */
  monitorId?: string;
  /** ADB device ID being used for playback. */
  deviceId?: string;
  /** Status of continuous playback (running, stopped, etc.). */
  status?: string;
}

export interface NotionToolInput {
  /** Action to perform on Notion. */
  action: 'open' | 'search' | 'open_page' | 'new_page' | 'google_login_assist';
  /** Search query for searching Notion content. */
  query?: string;
  /** Page ID for open_page action. */
  pageId?: string;
  /** Optional page path slug for open_page action. */
  pagePath?: string;
  /** For google_login_assist: where Google should return after account selection. Defaults to https://www.notion.so. */
  continueUrl?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface NotionToolOutput {
  success?: boolean;
  action?: string;
  query?: string;
  pageId?: string;
  pagePath?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: Record<string, string>;
  error?: string;
}

export interface OpenEvidenceToolInput {
  /** Action to perform on Open Evidence. */
  action: 'open' | 'search';
  /** Medical question or topic to search for. */
  query?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface OpenEvidenceToolOutput {
  success?: boolean;
  action?: string;
  query?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  error?: string;
}

export interface RedditToolInput {
  /** Action to perform on Reddit. */
  action: 'open' | 'search' | 'open_subreddit' | 'view_popular' | 'create_post';
  /** Query string for search actions. */
  query?: string;
  /** Subreddit name for open_subreddit (with or without r/ prefix). */
  subreddit?: string;
  /** Post title for create_post. */
  postTitle?: string;
  /** Optional body text for create_post. */
  postBody?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface RedditToolOutput {
  success?: boolean;
  action?: string;
  query?: string;
  subreddit?: string;
  postTitle?: string;
  postBody?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  drafted?: boolean;
  needsUserAction?: boolean;
  ready?: boolean;
  reason?: string;
  data?: Record<string, unknown>;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  error?: string;
}

export interface SlackToolInput {
  /** Action to perform on Slack. */
  action: 'open' | 'open_workspace' | 'open_channel' | 'search';
  /** Search query for search action. */
  query?: string;
  /** Slack workspace ID (e.g. T12345) for workspace-specific navigation. */
  workspaceId?: string;
  /** Slack channel ID (e.g. C12345) for open_channel action. */
  channelId?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface SlackToolOutput {
  success?: boolean;
  action?: string;
  query?: string;
  workspaceId?: string;
  channelId?: string;
  url?: string;
  title?: string;
  windowId?: string;
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  /** Structured diagnostics including logs, page state, and optional search redirect results. */
  data?: Record<string, string>;
  debugHint?: string;
  error?: string;
}

export interface SmartTvCrunchyrollToolInput {
  /** Action to perform against the Roku device. */
  action: 'discover' | 'launch' | 'play' | 'macro';
  /** Friendly name of the Roku device (default: SmartTV 4k). */
  deviceName?: string;
  /** Optional IP override to skip SSDP discovery. */
  deviceIp?: string;
  /** Roku channel name to launch (default: Crunchyroll). */
  appName?: string;
  /** Search query to type for play action (default: JoJo's Bizarre Adventure). */
  query?: string;
  /** Keypress macro to reach the in-app search UI. */
  openSearchMacro?: string[];
  /** Keypress macro to confirm and start playback after typing. */
  confirmPlayMacro?: string[];
  /** Keypress macro for the macro action. Use entries like wait:500 to pause. */
  macro?: string[];
  /** Text to type for the macro action. */
  text?: string;
  /** Wait time after launch before driving the UI. */
  waitMs?: number;
  /** Delay between keypresses. */
  keyDelayMs?: number;
  /** Discovery timeout for SSDP search. */
  ssdpTimeoutMs?: number;
}

export interface SmartTvCrunchyrollToolOutput {
  success?: boolean;
  action?: string;
  deviceName?: string;
  deviceIp?: string;
  appName?: string;
  appId?: string;
  query?: string;
  steps?: string[];
  devices?: RokuDevice[];
  error?: string;
}

export interface RokuDevice {
  name?: string;
  ip?: string;
  location?: string;
  model?: string;
  serial?: string;
}

export interface SunoToolInput {
  /** Action to perform on Suno. */
  action:
    | 'open'
    | 'generate_song'
    | 'generate_from_audio'
    | 'extend_song'
    | 'remix_song'
    | 'edit_song'
    | 'list_songs'
    | 'search_songs'
    | 'play_song'
    | 'download_audio'
    | 'google_login_assist'
    | 'list_google_accounts';
  /** Local audio/video file path to upload as an Audio Input (generate_from_audio). Prefer a cropped music-only segment with spoken commands removed. */
  audioPath?: string;
  /** Prompt or description for generating a song. */
  prompt?: string;
  /** Custom lyrics to use when generating a song. */
  lyrics?: string;
  /** Style or tags for the song (genre, mood, etc.). */
  style?: string;
  /** Optional song title. */
  title?: string;
  /** Keyword query for searching existing Suno songs. */
  query?: string;
  /** Whether to generate an instrumental track. */
  instrumental?: boolean;
  /** Suno song URL for play actions. */
  songUrl?: string;
  /** Suno song ID for play actions. */
  songId?: string;
  /** For google_login_assist/list_google_accounts: where Google should return after account selection. Defaults to https://suno.com/create. */
  continueUrl?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
  /** Preferred filename when downloading audio (download_audio). */
  downloadFileName?: string;
  /** Max time to wait for Suno to surface a song link after creation (generate_from_audio). */
  maxWaitMs?: number;
  /** Max number of songs returned by search_songs. */
  maxResults?: number;
}

export interface SunoToolOutput {
  success?: boolean;
  action?: string;
  prompt?: string;
  songUrl?: string;
  songId?: string;
  /** Best-effort result song URL after generate_from_audio. */
  resultSongUrl?: string;
  /** Best-effort result song ID after generate_from_audio. */
  resultSongId?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  /** Saved audio file path for download_audio. */
  downloadedFilePath?: string;
  /** Resolved song title for download_audio when available. */
  songTitle?: string;
  /** Resolved cover art URL for download_audio when available. */
  albumArtUrl?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: Record<string, string>;
  error?: string;
}

export interface VercelToolInput {
  /** Action to perform on Vercel. */
  action:
    | 'google_login_assist'
    | 'open'
    | 'new_project'
    | 'view_projects'
    | 'view_project'
    | 'view_deployments'
    | 'view_domains'
    | 'deploy'
    | 'open_link'
    | 'verify_deployment';
  /** Vercel team slug for team-specific actions. */
  team?: string;
  /** Project name for project-specific actions. */
  projectName?: string;
  /** Local directory path to deploy (deploy action). Defaults to current working directory. */
  projectPath?: string;
  /** Deploy to production (deploy action). Defaults to false (preview deployment). */
  prod?: boolean;
  /** For google_login_assist: URL to continue to after Vercel/Google auth. Defaults to https://vercel.com/dashboard. */
  continueUrl?: string;
  /** URL to open or verify in the browser (open_link / verify_deployment actions). Can be a Vercel deployment URL or any project link. */
  url?: string;
  /** For verify_deployment: optional text expected to appear in the page title or body. */
  expectedText?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface VercelToolOutput {
  success?: boolean;
  action?: string;
  team?: string;
  projectName?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  terminalWindowId?: string;
  deployOutput?: string;
  deployUrl?: string;
  exitCode?: number;
  verified?: boolean;
  needsUserAction?: boolean;
  continueUrl?: string;
  expectedText?: string;
  data?: Record<string, string>;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  error?: string;
}

export interface WeatherToolInput {
  /** Action to perform on Weather.com. */
  action: 'open' | 'search';
  /** Location query for search action. */
  query?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface WeatherToolOutput {
  success?: boolean;
  action?: string;
  query?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: Record<string, string>;
  error?: string;
}

export interface WikipediaToolInput {
  /** Action to perform on Wikipedia. */
  action: 'open' | 'search';
  /** Query string for search actions. */
  query?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface WikipediaToolOutput {
  success?: boolean;
  action?: string;
  query?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  error?: string;
}

export interface YahooToolInput {
  /** Action to perform on Yahoo. */
  action: 'open' | 'search' | 'latest_news' | 'search_news';
  /** Query string for search actions. */
  query?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface YahooToolOutput {
  success?: boolean;
  action?: string;
  query?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: Record<string, string>;
  error?: string;
}

export interface YelpToolInput {
  /** Action to perform on Yelp. */
  action: 'open' | 'find_food' | 'get_restaurant_details';
  /** Food or cuisine query for Yelp search. */
  query?: string;
  /** Optional location to search near. */
  location?: string;
  /** Restaurant page URL for get_restaurant_details. */
  restaurantUrl?: string;
  /** Results page to return (1-based). */
  page?: number;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface YelpToolOutput {
  success?: boolean;
  action?: string;
  query?: string;
  location?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: {
    page?: number;
    restaurants?: {
      title?: string;
      url?: string;
      rating?: number;
      reviewCount?: number;
      price?: string;
      categories?: string[];
      address?: string;
      neighborhood?: string;
      reviewSnippet?: string;
      imageUrl?: string;
    }[];
    restaurant?: {
      title?: string;
      url?: string;
      rating?: number;
      reviewCount?: number;
      price?: string;
      categories?: string[];
      address?: string;
      topDishes?: string[];
      reviewSnippets?: string[];
      imageUrl?: string;
    };
  };
  error?: string;
}

export interface YoutubeToolInput {
  /** Action to perform on YouTube. */
  action: 'open' | 'search' | 'play' | 'get_transcription' | 'google_login_assist';
  /** Query string for search/play actions. */
  query?: string;
  /** Direct YouTube URL for transcription. */
  videoUrl?: string;
  /** YouTube video ID for transcription. */
  videoId?: string;
  /** For google_login_assist: where Google should return after account selection. Defaults to https://www.youtube.com. */
  continueUrl?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Optional browser tab ID to target a specific tab. When provided with windowId, both are used to preserve exact tab context. */
  tabId?: string | number;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface YoutubeToolOutput {
  success?: boolean;
  action?: string;
  query?: string;
  url?: string;
  title?: string;
  windowId?: string;
  /** Browser tab ID associated with this result when available. Use with windowId to continue in the same tab. */
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: Record<string, string>;
  error?: string;
}

export interface AglitToolInput {
  /** Action to perform on the Aglit app. */
  action: 'view' | 'launch_agent' | 'execute_js' | 'view_logs' | 'click' | 'type' | 'open';
  /** Agent name to launch (for launch_agent action). Matches against agent display names. */
  agentName?: string;
  /** Agent ID to launch directly (alternative to agentName). */
  agentId?: string;
  /** JavaScript code to execute (for execute_js action). Runs in Electron renderer context. */
  code?: string;
  /** Log source to read (for view_logs action). */
  logSource?: 'main' | 'desktop' | 'public-api' | 'web' | 'mobile' | 'voice' | 'mcp-stdio' | 'all';
  /** Number of log lines to return. */
  logLines?: number;
  /** Filter logs containing this string. */
  logSearch?: string;
  /** Only show error-level logs. */
  errorsOnly?: boolean;
  /** Label of element to click (from view action output). For click action. */
  elementLabel?: string;
  /** Index of element to click (from view elements array). For click action. */
  elementIndex?: number;
  /** X coordinate for click (alternative to element selection). */
  x?: number;
  /** Y coordinate for click (alternative to element selection). */
  y?: number;
  /** Text to type (for type action). */
  text?: string;
  /** Press Enter after typing. */
  submit?: boolean;
  /** Target a specific window ID. */
  windowId?: string;
  /** Wait time after action. */
  waitMs?: number;
  /** Execution timeout for execute_js (ms). */
  timeout?: number;
}

export interface AglitToolOutput {
  success?: boolean;
  action?: string;
  appId?: string;
  windowId?: string;
  /** Clickable elements from view action */
  elements?: {
    index?: number;
    label?: string;
    type?: string;
    bounds?: number[];
    center?: {
      x?: number;
      y?: number;
    };
  }[];
  /** Available agents (from view action) */
  agents?: {
    name?: string;
    clickIndex?: number;
  }[];
  /** Info about launched agent */
  launchedAgent?: {
    name?: string;
    id?: string;
    sessionId?: string;
  };
  /** Result from execute_js action */
  jsResult?: string;
  /** Console logs from execute_js action */
  consoleLogs?: string[];
  /** App logs from view_logs action */
  logs?: string[];
  /** Info about clicked element */
  clickedElement?: Record<string, unknown>;
  error?: string;
}

export interface Vector3 {
  x?: number;
  y?: number;
  z?: number;
}

export interface BlenderToolInput {
  /** Action to perform in Blender. */
  action:
    | 'open_app'
    | 'view_app'
    | 'open_file'
    | 'view_file'
    | 'download_asset'
    | 'new_scene'
    | 'add_primitive'
    | 'add_ground_plane'
    | 'add_aglit_avatar_scene'
    | 'list_blend_assets'
    | 'import_blend_asset'
    | 'import_mesh'
    | 'set_world_background'
    | 'set_viewport_shading'
    | 'add_light'
    | 'add_light_preset'
    | 'remove_material_faces'
    | 'transform'
    | 'delete_object'
    | 'boolean'
    | 'list_objects'
    | 'save_project'
    | 'export_mesh';
  /** Path to a .blend or mesh file to open or operate on. */
  filePath?: string;
  /** Path to save the updated .blend file or export output. */
  outputPath?: string;
  /** Allow overwriting the input file when saving. */
  overwrite?: boolean;
  /** Direct URL to download an asset. */
  downloadUrl?: string;
  /** Where to store a downloaded asset (default: temp dir). */
  downloadPath?: string;
  /** Path to a .blend asset library file. */
  assetPath?: string;
  /** Asset type to append from a .blend library. */
  assetType?: 'object' | 'collection' | 'material';
  /** Single asset name to import. */
  assetName?: string;
  /** Multiple asset names to import. */
  assetNames?: string[];
  /** Link assets instead of appending (default false). */
  link?: boolean;
  /** Single material name to remove faces from. */
  materialName?: string;
  /** Multiple material names to remove faces from. */
  materialNames?: string[];
  /** Primitive mesh type to add. */
  primitive?: 'cube' | 'sphere' | 'cylinder' | 'cone' | 'plane' | 'torus';
  /** Name to assign to the created object. */
  name?: string;
  /** General size for primitives (interpreted as Blender size/radius). */
  size?: number;
  /** Radius for cylinders/cones/torus. */
  radius?: number;
  /** Depth/height for cylinders/cones. */
  depth?: number;
  /** Ground plane size. */
  groundSize?: number;
  /** Ground plane name. */
  groundName?: string;
  /** Ground plane color (RGB 0-1). */
  groundColor?: Vector3;
  /** Location for the new or transformed object. */
  location?: Vector3;
  /** Rotation (degrees) for the object. */
  rotation?: Vector3;
  /** Scale for the object. */
  scale?: Vector3;
  /** Target object name for transform/delete/boolean/export. */
  targetName?: string;
  /** Tool object name for boolean operations. */
  toolName?: string;
  /** Boolean operation to apply. */
  booleanOperation?: 'union' | 'difference' | 'intersect';
  /** Mesh export format. */
  exportFormat?: 'stl' | 'obj' | 'glb';
  /** Mesh import format override. */
  importFormat?: 'stl' | 'obj' | 'glb';
  /** World background color (RGB 0-1). */
  backgroundColor?: Vector3;
  /** World background strength. */
  backgroundStrength?: number;
  /** Path to an HDRI image to use for the world background. */
  hdriPath?: string;
  /** Viewport shading mode (best-effort). */
  shadingType?: 'SOLID' | 'MATERIAL' | 'RENDERED' | 'WIREFRAME';
  /** Light type for add_light. */
  lightType?: 'AREA' | 'SUN' | 'POINT' | 'SPOT';
  /** Light object name. */
  lightName?: string;
  /** Light energy value. */
  lightEnergy?: number;
  /** Light size (for area lights). */
  lightSize?: number;
  /** Light color (RGB 0-1). */
  lightColor?: Vector3;
  /** Light location. */
  lightLocation?: Vector3;
  /** Light rotation (degrees). */
  lightRotation?: Vector3;
  /** Lighting preset name. */
  lightPreset?: 'three_point';
  /** Start line for view_file (0-indexed). */
  lineRangeStart?: number;
  /** End line for view_file (0-indexed). */
  lineRangeEnd?: number;
  /** Delay in ms after opening the app or file. */
  waitMs?: number;
  /** Bundle ID override for the Blender app. */
  appId?: string;
  /** Path to the avatar VRM file to import. */
  avatarPath?: string;
  /** URL to download an HDRI for the background. */
  hdriUrl?: string;
}

export interface BlenderToolOutput {
  success?: boolean;
  action?: string;
  appId?: string;
  windowId?: string;
  filePath?: string;
  outputPath?: string;
  downloadPath?: string;
  exportPath?: string;
  /** Mesh object names after the action. */
  objects?: string[];
  assets?: {
    objects?: string[];
    collections?: string[];
    materials?: string[];
  };
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  /** Raw output from p1_file view action. */
  fileView?: Record<string, string>;
  message?: string;
  error?: string;
}

export interface ComfyUiToolInput {
  action: 'status' | 'open_ui';
  port?: number;
  timeoutMs?: number;
}

export interface ComfyUiToolOutput {
  success?: boolean;
  action?: string;
  message?: string;
  error?: string;
  result?: Record<string, string>;
}

export interface GimpToolInput {
  action: 'install' | 'status' | 'open_app' | 'setup_mcp';
  repoPath?: string;
  repoUrl?: string;
  installGimp?: boolean;
  installMcpBundle?: boolean;
  setupMcp?: boolean;
}

export interface GimpToolOutput {
  success?: boolean;
  action?: string;
  installed?: boolean;
  executablePath?: string;
  pluginInstalled?: boolean;
  pluginPath?: string;
  providerId?: string;
  repoPath?: string;
  message?: string;
  attempts?: string[];
  details?: Record<string, string>;
  error?: string;
}

export interface ClipInput {
  /** Path to the source video clip. */
  path: string;
  /** Optional clip start time in seconds. */
  startSec?: number;
  /** Optional clip end time in seconds. */
  endSec?: number;
}

export interface KdenliveToolInput {
  /** Action to perform. */
  action:
    | 'check_install'
    | 'open_app'
    | 'open_project'
    | 'render_project'
    | 'stitch_clips'
    | 'add_audio'
    | 'add_subtitles'
    | 'simple_edit';
  /** Desktop app ID override. */
  appId?: string;
  /** Delay after open actions. */
  waitMs?: number;
  /** Overwrite existing output files. */
  overwrite?: boolean;
  /** Keep intermediate temp artifacts. */
  keepIntermediate?: boolean;
  /** Path to a .kdenlive project file. */
  projectPath?: string;
  /** Path for rendered/edited output. */
  outputPath?: string;
  /** Kdenlive render preset name for render_project. */
  renderPreset?: string;
  /** Use detached async rendering for render_project. */
  renderAsync?: boolean;
  /** Suppress Kdenlive welcome screen when launching. */
  noWelcome?: boolean;
  /** Clip list for stitch_clips/simple_edit. Each item can be a path string or object. */
  clips?: string | ClipInput[];
  /** Input video path for add_audio/add_subtitles. */
  videoPath?: string;
  /** Audio track path for add_audio/simple_edit. */
  audioPath?: string;
  /** Audio handling mode. */
  audioMode?: 'mix' | 'replace';
  /** Audio offset in seconds. */
  audioOffsetSec?: number;
  /** Subtitle file path (e.g. .srt, .ass). */
  subtitlePath?: string;
  /** Subtitle mode: burn into pixels or mux as selectable subtitle track. */
  subtitleMode?: 'burn' | 'soft';
  /** Subtitle language code for soft subtitle mode (e.g. eng). */
  subtitleLanguage?: string;
  /** Per-command timeout in ms. */
  timeoutMs?: number;
  /** Explicit path to Kdenlive executable. */
  kdenlivePath?: string;
  /** Explicit path to FFmpeg executable. */
  ffmpegPath?: string;
  /** Explicit path to FFprobe executable. */
  ffprobePath?: string;
}

export interface KdenliveToolOutput {
  success?: boolean;
  action?: string;
  appId?: string;
  installed?: boolean;
  kdenlivePath?: string;
  ffmpegPath?: string;
  ffprobePath?: string;
  projectPath?: string;
  outputPath?: string;
  opened?: boolean;
  rendered?: boolean;
  pid?: number;
  steps?: string[];
  warnings?: string[];
  message?: string;
  error?: string;
}

export interface MeridianAiToolInput {
  /** Action to perform in Meridian. */
  action: 'ask_meridian';
  /** Message text to submit in Meridian chat input. */
  message: string;
  /** Path to Meridian.app (defaults to /Applications/Meridian.app). */
  appPath?: string;
  /** Optional override for Meridian bundle ID when attaching electron automation. */
  bundleId?: string;
  /** Delay after submit before capturing the post-send evidence frame. */
  waitMs?: number;
}

export interface MeridianAiToolOutput {
  success?: boolean;
  action?: string;
  appPath?: string;
  bundleId?: string;
  windowId?: string;
  sentMessage?: string;
  inputClick?: {
    x?: number;
    y?: number;
    screenshotWidth?: number;
    screenshotHeight?: number;
  };
  evidence?: {
    beforeSessionAssetUri?: string;
    afterSessionAssetUri?: string;
    beforeLocalPath?: string;
    afterLocalPath?: string;
  };
  error?: string;
}

export interface MeridianAppToolInput {
  /** Action to perform on the Meridian AI desktop app. */
  action:
    | 'view'
    | 'open'
    | 'ask_meridian'
    | 'send_message'
    | 'click'
    | 'type'
    | 'export_csv'
    | 'get_chat_history';
  /** Message to send in the chat (for ask_meridian or send_message actions). */
  message?: string;
  /** Wait for the AI to respond after sending a message. */
  waitForReply?: boolean;
  /** Maximum time to wait for AI reply in milliseconds. */
  replyTimeoutMs?: number;
  /** Include formulas in CSV export (for export_csv action). */
  includeFormulas?: boolean;
  /** Label of element to click (from view action output). */
  elementLabel?: string;
  /** Index of element to click (from view elements array). */
  elementIndex?: number;
  /** X coordinate for click. */
  x?: number;
  /** Y coordinate for click. */
  y?: number;
  /** Text to type (for type action). */
  text?: string;
  /** Press Enter after typing. */
  submit?: boolean;
  /** Target a specific window ID. */
  windowId?: string;
  /** Wait time after action. */
  waitMs?: number;
}

export interface MeridianAppToolOutput {
  success?: boolean;
  action?: string;
  appId?: string;
  windowId?: string;
  elements?: MeridianAppViewElement[];
  chatInput?: MeridianAppViewElement;
  sendButton?: MeridianAppViewElement;
  indexPath?: string;
  indexUri?: string;
  elementCount?: number;
  /** The message that was sent. */
  sentMessage?: string;
  /** The AI's response to the sent message. */
  aiReply?: string;
  /** Full chat history from the session. */
  chatHistory?: ChatMessage[];
  /** Exported CSV data content. */
  csvData?: string;
  /** Path where the CSV file was saved. */
  csvPath?: string;
  clickedElement?: MeridianAppViewElement;
  typedText?: string;
  error?: string;
}

export interface MeridianAppViewElement {
  index?: number;
  label?: string;
  type?: string;
  bounds?: number[];
  center?: {
    x?: number;
    y?: number;
  };
}

export interface ChatMessage {
  /** Who sent this message. */
  role: 'user' | 'assistant';
  /** The message content. */
  content: string;
  /** When the message was sent. */
  timestamp?: string;
}

export interface MuseScoreToolInput {
  /** Action to perform for MuseScore. */
  action:
    | 'check_install'
    | 'install_musescore'
    | 'install_mcp_plugin'
    | 'open_app'
    | 'view_app'
    | 'create_c_major_scale'
    | 'export_pdf'
    | 'export_audio'
    | 'export_musicxml'
    | 'render_c_major_scale';
  /** Desktop app identifier override for view_app. */
  appId?: string;
  /** Optional score file path to open when action=open_app. */
  filePath?: string;
  /** Input score path (for export_pdf/export_audio/export_musicxml). Supports .mscz/.mscx/.musicxml/.midi/.mid, etc. */
  inputPath?: string;
  /** Directory for generated outputs (create_c_major_scale/render_c_major_scale). Defaults to ~/Desktop if present. */
  outputDir?: string;
  /** Base filename (no extension) for generated outputs. Defaults to "c_major_scale". */
  baseName?: string;
  /** Explicit output path for generated MusicXML (create_c_major_scale). */
  scorePath?: string;
  /** Explicit output path for export (export_pdf/export_audio/export_musicxml). If omitted, defaults next to inputPath. */
  outputPath?: string;
  /** Audio format for export_audio/render_c_major_scale (e.g. mp3, wav, ogg). Default: mp3. */
  audioFormat?: string;
  /** MP3 bitrate in kbps when exporting .mp3 (default 192). */
  bitrateKbps?: number;
  /** Wait time after open/install actions. */
  waitMs?: number;
  /** When true, call view_app after action execution to refresh stream metadata. */
  updateLiveStream?: boolean;
  /** Force reinstall or overwrite behavior when applicable. */
  force?: boolean;
  /** Also install MCP plugin during install_musescore. */
  installPlugin?: boolean;
  /** Remote URL for the MuseScore MCP QML plugin. */
  pluginUrl?: string;
  /** Explicit output path for the plugin file. */
  pluginPath?: string;
  /** Use local QML file instead of downloading pluginUrl. */
  localPluginPath?: string;
  /** Overwrite plugin file if it already exists. */
  overwritePlugin?: boolean;
}

export interface MuseScoreToolOutput {
  success?: boolean;
  action?: string;
  appId?: string;
  /** Generated score path (MusicXML). */
  scorePath?: string;
  /** Exported PDF path. */
  pdfPath?: string;
  /** Exported audio path. */
  audioPath?: string;
  /** Whether the requested export(s) were produced. */
  exported?: boolean;
  installed?: boolean;
  executablePath?: string;
  pluginInstalled?: boolean;
  pluginPath?: string;
  installMethod?: string;
  attempts?: string[];
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  /** Whether live stream metadata was refreshed via view_app. */
  streamUpdated?: boolean;
  /** Details from the live stream refresh attempt. */
  streamMessage?: string;
  message?: string;
  nextSteps?: string[];
  error?: string;
}

export interface SpotifyToolInput {
  /** Action to perform on Spotify. */
  action:
    | 'open'
    | 'search'
    | 'play'
    | 'search_playlists'
    | 'play_discovery_weekly'
    | 'list_discovery_weekly_tracks';
  /** Query string for search/play/search_playlists actions. */
  query?: string;
  /** Maximum number of playlists or tracks to return for discovery/list actions. */
  limit?: number;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Browser type override. */
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Wait time after navigation. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
}

export interface SpotifyToolOutput {
  success?: boolean;
  action?: string;
  query?: string;
  url?: string;
  title?: string;
  windowId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: Record<string, string>;
  error?: string;
}

export interface BambuToolInput {
  /** Action to perform on the printer. */
  action:
    | 'list_printers'
    | 'get_status'
    | 'light_on'
    | 'light_off'
    | 'pause_print'
    | 'resume_print'
    | 'stop_print'
    | 'get_camera_url'
    | 'open_camera'
    | 'get_camera_snapshot'
    | 'emit_live_stream'
    | 'send_print';
  /** System printer id for p1_printers fallback. */
  printerId?: string;
  /** Printer hostname or IP address. */
  printerHost?: string;
  /** Printer serial number (optional). */
  serial?: string;
  /** Access token for LAN/cloud APIs (optional). */
  accessToken?: string;
  /** LAN access code for bambulabs_api (optional). */
  accessCode?: string;
  /** Direct camera stream URL (rtsp/http). */
  cameraUrl?: string;
  /** URL for a single camera snapshot image. */
  cameraSnapshotUrl?: string;
  /** Optional stream ID override for emit_live_stream. */
  streamId?: string;
  /** Optional stream type override for emit_live_stream. */
  streamType?: string;
  /** Stream status for emit_live_stream. */
  streamStatus?: 'running' | 'ended' | 'error';
  /** Agent ID override for emit_live_stream. */
  agentId?: string;
  /** Session ID override for emit_live_stream. */
  sessionId?: string;
  /** Override appId for emit_live_stream. */
  appId?: string;
  /** Override appName for emit_live_stream. */
  appName?: string;
  /** Override windowId for emit_live_stream. */
  windowId?: string;
  /** Override windowName for emit_live_stream. */
  windowName?: string;
  /** HTTP endpoint for printer status. */
  statusUrl?: string;
  /** HTTP endpoint for submitting print jobs. */
  submitUrl?: string;
  /** Optional endpoint to list printers from a custom service. */
  listUrl?: string;
  /** Base headers to send with API requests. */
  headers?: Record<string, string>;
  /** Headers to send with status requests. */
  statusHeaders?: Record<string, string>;
  /** Headers to send with print submission requests. */
  submitHeaders?: Record<string, string>;
  /** Headers to send with camera snapshot requests. */
  cameraHeaders?: Record<string, string>;
  /** Optional JSON body for status requests. */
  statusBody?: Record<string, string>;
  /** Optional JSON payload for print submission requests. */
  submitBody?: Record<string, string>;
  /** How to send print job payloads. */
  submitMode?: 'multipart' | 'json' | 'raw';
  /** Path to a local G-code/3MF file to submit or print. */
  filePath?: string;
  /** Multipart form field name for file uploads (default: file). */
  fileField?: string;
  /** Override filename in multipart uploads. */
  fileName?: string;
  /** Plate number for LAN print start (default: 1). */
  plateNumber?: number;
  /** Use p1_printers for list/print when true. */
  useSystemPrinters?: boolean;
  /** Include offline printers when listing system printers. */
  includeOffline?: boolean;
  /** Open HTTP camera URLs in a browser (open_camera). */
  openInBrowser?: boolean;
  /** HTTP timeout in milliseconds. */
  timeoutMs?: number;
  /** Optional list of known printers to return with list_printers. */
  configuredPrinters?: {
    id?: string;
    name?: string;
    model?: string;
    host?: string;
    serial?: string;
    source?: string;
    status?: string;
    online?: boolean;
  }[];
}

export interface BambuToolOutput {
  success: boolean;
  action: string;
  printers?: {
    id?: string;
    name?: string;
    model?: string;
    host?: string;
    serial?: string;
    source?: string;
    status?: string;
    online?: boolean;
    data?: Record<string, string>;
  }[];
  status?: string;
  cameraUrl?: string;
  cameraSnapshotPath?: string;
  stream?: Record<string, string>;
  job?: string;
  request?: {
    url?: string;
    method?: string;
    status?: number;
  };
  data?: Record<string, string>;
  error?: string;
}

export type CustomWebAmazonToolRequest = AmazonToolInput;

export type CustomWebAmazonToolResponse = AmazonToolOutput;

export type CustomWebBlockchainExplorerToolRequest = BlockchainExplorerInput;

export type CustomWebBlockchainExplorerToolResponse = BlockchainExplorerOutput;

export type CustomWebChatgptToolRequest = ChatgptToolInput;

export type CustomWebChatgptToolResponse = ChatgptToolOutput;

export type CustomWebClaudeToolRequest = ClaudeToolInput;

export type CustomWebClaudeToolResponse = ClaudeToolOutput;

export type CustomWebCloudflareToolRequest = CloudflareToolInput;

export type CustomWebCloudflareToolResponse = CloudflareToolOutput;

export type CustomWebCnnToolRequest = CnnToolInput;

export type CustomWebCnnToolResponse = CnnToolOutput;

export type CustomWebConfluenceToolRequest = ConfluenceToolInput;

export type CustomWebConfluenceToolResponse = ConfluenceToolOutput;

export type CustomWebCrunchyrollToolRequest = CrunchyrollToolInput;

export type CustomWebCrunchyrollToolResponse = CrunchyrollToolOutput;

export type CustomWebDatadogToolRequest = DatadogToolInput;

export type CustomWebDatadogToolResponse = DatadogToolOutput;

export type CustomWebDoordashToolRequest = DoordashToolInput;

export type CustomWebDoordashToolResponse = DoordashToolOutput;

export type CustomWebFacebookToolRequest = FacebookToolInput;

export type CustomWebFacebookToolResponse = FacebookToolOutput;

export type CustomWebFacebookFriendsToolRequest = FacebookFriendsInput;

export type CustomWebFacebookFriendsToolResponse = FacebookFriendsOutput;

export type CustomWebFacebookMessageToolRequest = FacebookMessageInput;

export type CustomWebFacebookMessageToolResponse = FacebookMessageOutput;

export type CustomWebFoxnewsToolRequest = FoxnewsToolInput;

export type CustomWebFoxnewsToolResponse = FoxnewsToolOutput;

export type CustomWebGeminiToolRequest = GeminiToolInput;

export type CustomWebGeminiToolResponse = GeminiToolOutput;

export type CustomWebGmailToolRequest = GmailToolInput;

export type CustomWebGmailToolResponse = GmailToolOutput;

export type CustomWebGoogleToolRequest = GoogleToolInput;

export type CustomWebGoogleToolResponse = GoogleToolOutput;

export type CustomWebGoogleAnalyticsToolRequest = GoogleAnalyticsToolInput;

export type CustomWebGoogleAnalyticsToolResponse = GoogleAnalyticsToolOutput;

export type CustomWebGoogleCalendarToolRequest = GoogleCalendarToolInput;

export type CustomWebGoogleCalendarToolResponse = GoogleCalendarToolOutput;

export type CustomWebGoogleSearchConsoleToolRequest = SearchConsoleToolInput;

export type CustomWebGoogleSearchConsoleToolResponse = SearchConsoleToolOutput;

export type CustomWebGoogleSheetsToolRequest = GoogleSheetsGeminiToolInput;

export type CustomWebGoogleSheetsToolResponse = GoogleSheetsGeminiToolOutput;

export type CustomWebGrokToolRequest = GrokToolInput;

export type CustomWebGrokToolResponse = GrokToolOutput;

export type CustomWebJiraToolRequest = JiraToolInput;

export type CustomWebJiraToolResponse = JiraToolOutput;

export type CustomWebLinearToolRequest = LinearToolInput;

export type CustomWebLinearToolResponse = LinearToolOutput;

export type CustomWebLinkedinToolRequest = LinkedinToolInput;

export type CustomWebLinkedinToolResponse = LinkedinToolOutput;

export type CustomWebMeridianToolRequest = MeridianToolInput;

export type CustomWebMeridianToolResponse = MeridianToolOutput;

export type CustomWebMeshyAiToolRequest = MeshyWebToolInput;

export type CustomWebMeshyAiToolResponse = MeshyWebToolOutput;

export type CustomWebNetflixToolRequest = NetflixToolInput;

export type CustomWebNetflixToolResponse = NetflixToolOutput;

export type CustomWebNotionToolRequest = NotionToolInput;

export type CustomWebNotionToolResponse = NotionToolOutput;

export type CustomWebOpenEvidenceToolRequest = OpenEvidenceToolInput;

export type CustomWebOpenEvidenceToolResponse = OpenEvidenceToolOutput;

export type CustomWebRedditToolRequest = RedditToolInput;

export type CustomWebRedditToolResponse = RedditToolOutput;

export type CustomWebSlackToolRequest = SlackToolInput;

export type CustomWebSlackToolResponse = SlackToolOutput;

export type CustomWebSmarttvCrunchyrollToolRequest = SmartTvCrunchyrollToolInput;

export type CustomWebSmarttvCrunchyrollToolResponse = SmartTvCrunchyrollToolOutput;

export type CustomWebSunoToolRequest = SunoToolInput;

export type CustomWebSunoToolResponse = SunoToolOutput;

export type CustomWebVercelToolRequest = VercelToolInput;

export type CustomWebVercelToolResponse = VercelToolOutput;

export type CustomWebWeatherToolRequest = WeatherToolInput;

export type CustomWebWeatherToolResponse = WeatherToolOutput;

export type CustomWebWikipediaToolRequest = WikipediaToolInput;

export type CustomWebWikipediaToolResponse = WikipediaToolOutput;

export type CustomWebYahooToolRequest = YahooToolInput;

export type CustomWebYahooToolResponse = YahooToolOutput;

export type CustomWebYelpToolRequest = YelpToolInput;

export type CustomWebYelpToolResponse = YelpToolOutput;

export type CustomWebYoutubeToolRequest = YoutubeToolInput;

export type CustomWebYoutubeToolResponse = YoutubeToolOutput;

export type CustomAglitToolRequest = AglitToolInput;

export type CustomAglitToolResponse = AglitToolOutput;

export type CustomBlenderToolRequest = BlenderToolInput;

export type CustomBlenderToolResponse = BlenderToolOutput;

export type CustomComfyUiToolRequest = ComfyUiToolInput;

export type CustomComfyUiToolResponse = ComfyUiToolOutput;

export type CustomGimpToolRequest = GimpToolInput;

export type CustomGimpToolResponse = GimpToolOutput;

export type CustomKdenliveToolRequest = KdenliveToolInput;

export type CustomKdenliveToolResponse = KdenliveToolOutput;

export type CustomMeridianAiToolRequest = MeridianAiToolInput;

export type CustomMeridianAiToolResponse = MeridianAiToolOutput;

export type CustomMeridianAppToolRequest = MeridianAppToolInput;

export type CustomMeridianAppToolResponse = MeridianAppToolOutput;

export type CustomMusescoreToolRequest = MuseScoreToolInput;

export type CustomMusescoreToolResponse = MuseScoreToolOutput;

export type CustomSpotifyToolRequest = SpotifyToolInput;

export type CustomSpotifyToolResponse = SpotifyToolOutput;

export type CustomBambuToolRequest = BambuToolInput;

export type CustomBambuToolResponse = BambuToolOutput;
