// Auto-generated from packages/web-and-app-tools/specs/*.openapi.json. Do not edit manually.

export interface GoogleToolInput {
  /** Action to perform on Google. */
  action: "open" | "search" | "search_images" | "search_shop" | "search_news" | "search_videos";
  /** Query string for search actions. */
  query?: string;
  /** Reuse an existing browser window ID. */
  windowId?: string;
  /** Browser type override. */
  browserType?: "chrome" | "safari" | "firefox" | "edge";
  /** Display number to open the browser on (0 = primary). */
  displayNumber?: number;
  /** Google hl parameter (language code). */
  language?: string;
  /** Google gl parameter (region code). */
  region?: string;
  /** SafeSearch setting. */
  safe?: "active" | "off";
  /** Maximum number of results to return. */
  limit?: number;
  /** Result page number for web search (1-indexed). */
  page?: number;
  /** Wait time after navigation or submit. */
  waitMs?: number;
  /** Include desktop view index metadata in output. */
  returnView?: boolean;
  /** Use desktop view/click/type for search (default true). */
  useDesktop?: boolean;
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
  view?: DesktopViewSummary;
  results?: GoogleSearchResult[];
  images?: GoogleImageResult[];
  products?: GoogleProductResult[];
  automation?: GoogleAutomationTrace;
  error?: string;
}

export interface DesktopViewSummary {
  indexPath?: string;
  indexUri?: string;
  windowId?: string;
}

export interface GoogleSearchResult {
  title?: string;
  url?: string;
  snippet?: string;
}

export interface GoogleImageResult {
  alt?: string;
  imageUrl?: string;
  thumbnailUrl?: string;
  pageUrl?: string;
}

export interface GoogleProductResult {
  title?: string;
  price?: string;
  merchant?: string;
  url?: string;
}

export interface GoogleAutomationTrace {
  /** Primary automation path: vision, js-focus, or js-submit. */
  method?: string;
  usedVision?: boolean;
  usedJsFocus?: boolean;
  usedJsSubmit?: boolean;
  notes?: string;
}

export type CustomGoogleToolRequest = GoogleToolInput;

export type CustomGoogleToolResponse = GoogleToolOutput;
