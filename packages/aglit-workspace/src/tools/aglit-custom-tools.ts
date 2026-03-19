import type { CustomToolRecordDef } from '@aglit-ai/types';

// Built-in custom web tools already ship with the app runtime. This package
// keeps an explicit allowlist for agent/task conventions without importing
// placeholder tool records that have no executable source on disk.
export const AGLIT_CUSTOM_TOOL_ALLOWLIST = [
  'custom_web_cloudflare',
  'custom_web_chatgpt',
  'custom_web_reddit',
  'custom_web_microsoft',
  'custom_web_microsoft_365',
  'custom_web_linear',
  'custom_web_github',
  'custom_web_vercel',
  'custom_web_jira',
  'custom_web_confluence',
  'custom_web_datadog',
  'custom_web_notion',
  'custom_web_slack',
  'custom_web_gmail',
  'custom_web_google_calendar',
  'custom_web_google_analytics',
  'custom_web_google_search_console',
  'custom_web_google_docs',
  'custom_web_google_sheets',
  'custom_web_google_slides',
] as const;

export const AGLIT_CUSTOM_TOOLS: CustomToolRecordDef[] = [];
