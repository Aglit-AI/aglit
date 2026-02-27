import type { CustomToolRecordDef } from '@aglit-ai/types';

// Built-in custom web tools already ship with the app runtime. This package
// keeps an explicit allowlist for agent/task conventions without importing
// placeholder tool records that have no executable source on disk.
export const AGLIT_CUSTOM_TOOL_ALLOWLIST = [
  'custom_web_cloudflare',
  'custom_web_reddit',
  'custom_web_linear',
] as const;

export const AGLIT_CUSTOM_TOOLS: CustomToolRecordDef[] = [];
