// Auto-generated from packages/web-and-app-tools/specs/*.openapi.json. Do not edit manually.

export interface AmazonToolInput {
  /** Action to perform on Amazon. */
  action: "open" | "search";
  /** Query string for search actions. */
  query?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Browser type override. */
  browserType?: "chrome" | "safari" | "firefox" | "edge";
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

export interface BlockchainExplorerInput {
  /** Action: get_transactions (scrape tx list) or get_address_info (balance/summary). */
  action: "get_transactions" | "get_address_info";
  /** Wallet address (BTC or ETH format). */
  address: string;
  /** Blockchain: btc or eth (default: eth). */
  chain?: "btc" | "eth";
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
  action: "open" | "ask";
  /** Prompt to send for ask action. */
  prompt?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Browser type override. */
  browserType?: "chrome" | "safari" | "firefox" | "edge";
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
  action: "open" | "ask";
  /** Prompt to send for ask action. */
  prompt?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Browser type override. */
  browserType?: "chrome" | "safari" | "firefox" | "edge";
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
  action: "open" | "latest_news";
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Browser type override. */
  browserType?: "chrome" | "safari" | "firefox" | "edge";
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
  action: "open" | "search" | "play" | "play_on_tv";
  /** Query string for search/play actions. */
  query?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Browser type override. */
  browserType?: "chrome" | "safari" | "firefox" | "edge";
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
  action: "open" | "find_food";
  /** Food query for find_food action. */
  query?: string;
  /** Results page to return (1-based). */
  page?: number;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Browser type override. */
  browserType?: "chrome" | "safari" | "firefox" | "edge";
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
  action: "open" | "latest_news";
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Browser type override. */
  browserType?: "chrome" | "safari" | "firefox" | "edge";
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
  action: "open" | "ask";
  /** Prompt to send for ask action. */
  prompt?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Browser type override. */
  browserType?: "chrome" | "safari" | "firefox" | "edge";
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
  action: "open" | "search";
  /** Query string for search actions. */
  query?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Browser type override. */
  browserType?: "chrome" | "safari" | "firefox" | "edge";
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
  action: "open" | "ask";
  /** Prompt to send for ask action. */
  prompt?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Browser type override. */
  browserType?: "chrome" | "safari" | "firefox" | "edge";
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
  action: "open" | "search";
  /** Query string for search actions. */
  query?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Browser type override. */
  browserType?: "chrome" | "safari" | "firefox" | "edge";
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

export interface MeridianToolInput {
  /** Action to perform on Meridian AI. */
  action: "open" | "login" | "download";
  /** Email address for login. */
  email?: string;
  /** Password for login. */
  password?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Browser type override. */
  browserType?: "chrome" | "safari" | "firefox" | "edge";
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
  action: "view" | "open" | "send_message" | "click" | "type" | "export_csv" | "get_chat_history";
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
  role: "user" | "assistant";
  /** The message content. */
  content: string;
  /** When the message was sent. */
  timestamp?: string;
}

export interface NetflixToolInput {
  /** Action to perform on Netflix. */
  action: "open" | "search" | "play";
  /** Query string for search/play actions. */
  query?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Browser type override. */
  browserType?: "chrome" | "safari" | "firefox" | "edge";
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
  action: "discover" | "launch" | "play" | "macro";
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
  action: "open" | "search" | "play";
  /** Query string for search/play actions. */
  query?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Browser type override. */
  browserType?: "chrome" | "safari" | "firefox" | "edge";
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

export interface WeatherToolInput {
  /** Action to perform on Weather.com. */
  action: "open" | "search";
  /** Location query for search action. */
  query?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Browser type override. */
  browserType?: "chrome" | "safari" | "firefox" | "edge";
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
  action: "open" | "search";
  /** Query string for search actions. */
  query?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Browser type override. */
  browserType?: "chrome" | "safari" | "firefox" | "edge";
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
  action: "open" | "search" | "latest_news";
  /** Query string for search actions. */
  query?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Browser type override. */
  browserType?: "chrome" | "safari" | "firefox" | "edge";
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
  action: "open" | "search" | "play" | "get_transcription";
  /** Query string for search/play actions. */
  query?: string;
  /** Direct YouTube video URL (e.g., https://www.youtube.com/watch?v=VIDEO_ID) */
  videoUrl?: string;
  /** YouTube video ID (e.g., pHJIhxZEoxg) */
  videoId?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Browser type override. */
  browserType?: "chrome" | "safari" | "firefox" | "edge";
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

export type CustomWeatherToolRequest = WeatherToolInput;

export type CustomWeatherToolResponse = WeatherToolOutput;

export type CustomWikipediaToolRequest = WikipediaToolInput;

export type CustomWikipediaToolResponse = WikipediaToolOutput;

export type CustomYahooToolRequest = YahooToolInput;

export type CustomYahooToolResponse = YahooToolOutput;

export type CustomYoutubeToolRequest = YoutubeToolInput;

export type CustomYoutubeToolResponse = YoutubeToolOutput;
