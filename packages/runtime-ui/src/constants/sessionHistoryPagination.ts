export const LIVE_STREAM_HYDRATION_TAIL = 8;
export const OLDER_SESSION_HISTORY_PAGE_SIZE = 30;
export const INITIAL_CHAT_HISTORY_READ = {
  includeMessages: true,
  includeToolExecutions: true,
  compactHistory: true,
  messageLimit: 5,
  messageOffset: 0,
  toolExecutionLimit: 1,
  toolExecutionOffset: 0,
} as const;
export const INITIAL_SESSION_HISTORY_PAGE_SIZE = 20;
export const RECENT_CONVERSATIONS_PAGE_SIZE = 50;
// Newest actionable tool pills for the current turn. Older reasoning paginates later.
export const INITIAL_LATEST_TOOL_EXECUTION_LIMIT = 8;
