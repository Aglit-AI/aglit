/** Built-in browser-only wrappers retired in favor of native browser control.
 * Keep this deny list for installed copies and saved agent assignments. API-backed
 * custom integrations and user-authored tools remain available. Historical audit
 * records may still reference these IDs, but they must never execute again. */
export const RETIRED_WEBSITE_TOOL_IDS = [
  'custom_web_abcnews',
  'custom_web_amazon',
  'custom_web_apnews',
  'custom_web_bbc',
  'custom_web_blockchain_explorer',
  'custom_web_cbsnews',
  'custom_web_chatgpt',
  'custom_web_claude',
  'custom_web_cloudflare',
  'custom_web_cnn',
  'custom_web_crunchyroll',
  'custom_web_doordash',
  'custom_web_facebook_friends',
  'custom_web_foxnews',
  'custom_web_gemini',
  'custom_web_google',
  'custom_web_google_analytics',
  'custom_web_google_calendar',
  'custom_web_google_search_console',
  'custom_web_grok',
  'custom_web_linear',
  'custom_web_meridian',
  'custom_web_nbcnews',
  'custom_web_netflix',
  'custom_web_notion',
  'custom_web_nytimes',
  'custom_web_open_evidence',
  'custom_web_reddit',
  'custom_web_reuters',
  'custom_web_smarttv_crunchyroll',
  'custom_web_tiktok',
  'custom_web_washingtonpost',
  'custom_web_weather',
  'custom_web_yahoo',
  'custom_web_yelp',
  'custom_web_youtube',
] as const;
const retiredWebsiteTools = new Set<string>(RETIRED_WEBSITE_TOOL_IDS);
export function isRetiredWebsiteTool(toolId: unknown): boolean {
  return typeof toolId === 'string' && retiredWebsiteTools.has(toolId.trim());
}
