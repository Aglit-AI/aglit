// Auto-generated from packages/web-and-app-tools/specs/*.openapi.json. Do not edit manually.

export interface AmazonToolInput {
  /** Action to perform on Amazon. */
  action: 'open' | 'search';
  /** Query string for search actions. */
  query?: string;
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

export interface AmazonToolOutput {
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
    | 'import_mesh'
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
  /** Start line for view_file (0-indexed). */
  lineRangeStart?: number;
  /** End line for view_file (0-indexed). */
  lineRangeEnd?: number;
  /** Delay in ms after opening the app or file. */
  waitMs?: number;
  /** Bundle ID override for the Blender app. */
  appId?: string;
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
  action: 'open' | 'ask' | 'search_conversations';
  /** Prompt to send for ask action. */
  prompt?: string;
  /** Conversation name query for search_conversations. */
  query?: string;
  /** Open the first matching conversation after search. */
  openFirst?: boolean;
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

export interface ChatgptToolOutput {
  success?: boolean;
  action?: string;
  prompt?: string;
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

export interface ClaudeToolInput {
  /** Action to perform on Claude. */
  action: 'open' | 'ask' | 'search_conversations';
  /** Prompt to send for ask action. */
  prompt?: string;
  /** Conversation name query for search_conversations. */
  query?: string;
  /** Open the first matching conversation after search. */
  openFirst?: boolean;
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

export interface ClaudeToolOutput {
  success?: boolean;
  action?: string;
  prompt?: string;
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

export interface CnnToolInput {
  /** Action to perform on CNN. */
  action: 'open' | 'latest_news';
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

export interface CnnToolOutput {
  success?: boolean;
  action?: string;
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

export interface CrunchyrollToolInput {
  /** Action to perform on Crunchyroll. */
  action: 'open' | 'search' | 'play' | 'play_on_tv';
  /** Query string for search/play actions. */
  query?: string;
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
  /** ADB device id (ip:port) for Android TV playback. */
  tvDeviceId?: string;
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
  tvEpisodeNumber?: number;
  tvSeasonNumber?: number;
  steps?: string[];
  error?: string;
}

export interface DoordashToolInput {
  /** Action to perform on DoorDash. */
  action: 'open' | 'find_food';
  /** Food query for find_food action. */
  query?: string;
  /** Results page to return (1-based). */
  page?: number;
  /** Reuse an existing browser window ID. */
  windowId?: string;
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
  };
  error?: string;
}

export interface FoxnewsToolInput {
  /** Action to perform on Fox News. */
  action: 'open' | 'latest_news';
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

export interface FoxnewsToolOutput {
  success?: boolean;
  action?: string;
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

export interface GeminiToolInput {
  /** Action to perform on Gemini. */
  action: 'open' | 'ask' | 'search_conversations';
  /** Prompt to send for ask action. */
  prompt?: string;
  /** Conversation name query for search_conversations. */
  query?: string;
  /** Open the first matching conversation after search. */
  openFirst?: boolean;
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

export interface GeminiToolOutput {
  success?: boolean;
  action?: string;
  prompt?: string;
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

export interface GoogleToolInput {
  /** Action to perform on Google. */
  action: 'open' | 'search';
  /** Query string for search actions. */
  query?: string;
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

export interface GoogleToolOutput {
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
  error?: string;
}

export interface GrokToolInput {
  /** Action to perform on Grok. */
  action: 'open' | 'ask' | 'search_conversations';
  /** Prompt to send for ask action. */
  prompt?: string;
  /** Conversation name query for search_conversations. */
  query?: string;
  /** Open the first matching conversation after search. */
  openFirst?: boolean;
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

export interface GrokToolOutput {
  success?: boolean;
  action?: string;
  prompt?: string;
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
    | 'send_message';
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
  /** Confirm deletion prompt when removing a post. */
  confirmDelete?: boolean;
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

export interface MeridianAppToolInput {
  /** Action to perform on the Meridian AI desktop app. */
  action: 'view' | 'open' | 'send_message' | 'click' | 'type' | 'export_csv' | 'get_chat_history';
  /** Message to send in the chat (for send_message action). */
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

export interface NetflixToolInput {
  /** Action to perform on Netflix. */
  action: 'open' | 'search' | 'play';
  /** Query string for search/play actions. */
  query?: string;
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

export interface NetflixToolOutput {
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

export interface SpotifyToolInput {
  /** Action to perform on Spotify. */
  action: 'open' | 'search' | 'play';
  /** Query string for search/play actions. */
  query?: string;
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

export interface SunoToolInput {
  /** Action to perform on Suno. */
  action: 'open' | 'generate_song' | 'list_songs' | 'play_song';
  /** Prompt or description for generating a song. */
  prompt?: string;
  /** Custom lyrics to use when generating a song. */
  lyrics?: string;
  /** Style or tags for the song (genre, mood, etc.). */
  style?: string;
  /** Optional song title. */
  title?: string;
  /** Whether to generate an instrumental track. */
  instrumental?: boolean;
  /** Suno song URL for play actions. */
  songUrl?: string;
  /** Suno song ID for play actions. */
  songId?: string;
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

export interface SunoToolOutput {
  success?: boolean;
  action?: string;
  prompt?: string;
  songUrl?: string;
  songId?: string;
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

export interface WeatherToolInput {
  /** Action to perform on Weather.com. */
  action: 'open' | 'search';
  /** Location query for search action. */
  query?: string;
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

export interface WeatherToolOutput {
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

export interface WikipediaToolInput {
  /** Action to perform on Wikipedia. */
  action: 'open' | 'search';
  /** Query string for search actions. */
  query?: string;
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

export interface WikipediaToolOutput {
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
  error?: string;
}

export interface YahooToolInput {
  /** Action to perform on Yahoo. */
  action: 'open' | 'search' | 'latest_news';
  /** Query string for search actions. */
  query?: string;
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

export interface YahooToolOutput {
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

export interface YoutubeToolInput {
  /** Action to perform on YouTube. */
  action: 'open' | 'search' | 'play' | 'get_transcription';
  /** Query string for search/play actions. */
  query?: string;
  /** Direct YouTube video URL (e.g., https://www.youtube.com/watch?v=VIDEO_ID) */
  videoUrl?: string;
  /** YouTube video ID (e.g., pHJIhxZEoxg) */
  videoId?: string;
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

export interface YoutubeToolOutput {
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
  data?: Record<string, unknown> & {
    /** For play action: whether the first video was clicked */
    clicked?: boolean;
    /** Video title */
    title?: string;
    /** Array of caption entries with timestamps */
    transcription?: {
      /** Timestamp in HH:MM:SS format */
      timestamp?: string;
      /** Caption text for this timestamp */
      text?: string;
    }[];
  };
  error?: string;
}

export type CustomAmazonToolRequest = AmazonToolInput;

export type CustomAmazonToolResponse = AmazonToolOutput;

export type CustomBambuA1ToolRequest = BambuToolInput;

export type CustomBambuA1ToolResponse = BambuToolOutput;

export type CustomBlenderToolRequest = BlenderToolInput;

export type CustomBlenderToolResponse = BlenderToolOutput;

export type CustomBlockchainExplorerToolRequest = BlockchainExplorerInput;

export type CustomBlockchainExplorerToolResponse = BlockchainExplorerOutput;

export type CustomChatgptToolRequest = ChatgptToolInput;

export type CustomChatgptToolResponse = ChatgptToolOutput;

export type CustomClaudeToolRequest = ClaudeToolInput;

export type CustomClaudeToolResponse = ClaudeToolOutput;

export type CustomCnnToolRequest = CnnToolInput;

export type CustomCnnToolResponse = CnnToolOutput;

export type CustomCrunchyrollToolRequest = CrunchyrollToolInput;

export type CustomCrunchyrollToolResponse = CrunchyrollToolOutput;

export type CustomDoordashToolRequest = DoordashToolInput;

export type CustomDoordashToolResponse = DoordashToolOutput;

export type CustomFoxnewsToolRequest = FoxnewsToolInput;

export type CustomFoxnewsToolResponse = FoxnewsToolOutput;

export type CustomGeminiToolRequest = GeminiToolInput;

export type CustomGeminiToolResponse = GeminiToolOutput;

export type CustomGoogleToolRequest = GoogleToolInput;

export type CustomGoogleToolResponse = GoogleToolOutput;

export type CustomGrokToolRequest = GrokToolInput;

export type CustomGrokToolResponse = GrokToolOutput;

export type CustomLinkedinToolRequest = LinkedinToolInput;

export type CustomLinkedinToolResponse = LinkedinToolOutput;

export type CustomMeridianToolRequest = MeridianToolInput;

export type CustomMeridianToolResponse = MeridianToolOutput;

export type CustomMeridianAppToolRequest = MeridianAppToolInput;

export type CustomMeridianAppToolResponse = MeridianAppToolOutput;

export type CustomNetflixToolRequest = NetflixToolInput;

export type CustomNetflixToolResponse = NetflixToolOutput;

export type CustomSmarttvCrunchyrollToolRequest = SmartTvCrunchyrollToolInput;

export type CustomSmarttvCrunchyrollToolResponse = SmartTvCrunchyrollToolOutput;

export type CustomSpotifyToolRequest = SpotifyToolInput;

export type CustomSpotifyToolResponse = SpotifyToolOutput;

export type CustomSunoToolRequest = SunoToolInput;

export type CustomSunoToolResponse = SunoToolOutput;

export type CustomWeatherToolRequest = WeatherToolInput;

export type CustomWeatherToolResponse = WeatherToolOutput;

export type CustomWikipediaToolRequest = WikipediaToolInput;

export type CustomWikipediaToolResponse = WikipediaToolOutput;

export type CustomYahooToolRequest = YahooToolInput;

export type CustomYahooToolResponse = YahooToolOutput;

export type CustomYoutubeToolRequest = YoutubeToolInput;

export type CustomYoutubeToolResponse = YoutubeToolOutput;

export interface DatadogToolInput {
  /** Action to perform on Datadog. */
  action:
    | 'open'
    | 'view_dashboards'
    | 'view_alerts'
    | 'view_monitors'
    | 'view_logs'
    | 'view_apm'
    | 'view_infrastructure'
    | 'view_incidents'
    | 'search_logs';
  /** Query string for log search actions. */
  query?: string;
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

export interface DatadogToolOutput {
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
  error?: string;
}

export type CustomDatadogToolRequest = DatadogToolInput;

export type CustomDatadogToolResponse = DatadogToolOutput;
