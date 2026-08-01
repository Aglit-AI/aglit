const GENERIC_ACTION_REASONS: Record<string, string> = {
  attach_debugger: 'Connecting to browser',
  click: 'Clicking',
  close_tab: 'Closing a tab',
  create: 'Creating an item',
  delete: 'Deleting an item',
  execute: 'Running an action',
  execute_javascript: 'Checking the page',
  find: 'Searching',
  get: 'Checking details',
  list: 'Checking items',
  list_browsers: 'Checking browsers',
  list_history: 'Checking browser history',
  list_tabs: 'Checking browser tabs',
  list_windows: 'Checking windows',
  navigate: 'Opening a page',
  open_tab: 'Opening a tab',
  query: 'Searching',
  read: 'Reading',
  run: 'Running a task',
  search: 'Searching',
  search_content: 'Searching files',
  search_paths: 'Searching files',
  scroll: 'Scrolling',
  switch_tab: 'Switching tabs',
  type: 'Typing',
  update: 'Updating an item',
  view: 'Viewing',
};

const TOOL_ACTION_REASONS: Record<string, Record<string, string>> = {
  p1_chat: {
    get: 'Getting chat details',
    list: 'Listing chats',
    search: 'Searching chats',
    view: 'Viewing chat',
  },
  p1_desktop: {
    accessibility: 'Reading desktop controls',
    get_displays: 'Listing displays',
    get_menu: 'Reading app menus',
    list: 'Listing open windows',
    list_apps: 'Listing open apps',
    screenshot: 'Capturing desktop',
    view: 'Viewing desktop',
  },
  p1_task: {
    continue: 'Finding matching tasks',
    get: 'Getting task details',
    get_run: 'Getting task run details',
    list: 'Listing tasks',
    list_runs: 'Listing task runs',
    summarize_workspace: 'Summarizing workspace tasks',
  },
  p1_todo: {
    add: 'Adding todos',
    mark_done: 'Completing a todo',
    view: 'Listing todos',
  },
};

/** Build a bounded presentation label from the canonical action only. */
export function buildDefaultToolReason(actionType: string, meta: Record<string, any> = {}): string {
  const pickString = (...candidates: Array<unknown>): string | null => {
    for (const candidate of candidates) {
      if (typeof candidate === 'string') {
        const trimmed = candidate.trim();
        if (trimmed.length > 0) {
          return trimmed;
        }
      }
    }
    return null;
  };

  if (typeof actionType === 'string' && actionType.trim().length > 0) {
    const actionKey = actionType
      .trim()
      .toLowerCase()
      .replace(/[-\s]+/g, '_');
    const toolName = pickString(meta?.toolName)?.toLowerCase() ?? '';
    const toolReason = TOOL_ACTION_REASONS[toolName]?.[actionKey];
    if (toolReason) {
      return toolReason;
    }
    const genericReason = GENERIC_ACTION_REASONS[actionKey];
    if (genericReason) {
      if (genericReason === 'Searching') {
        const resource = pickString(meta?.displayName, meta?.toolName)?.toLowerCase() ?? '';
        if (resource.includes('file')) return 'Searching files';
      }
      return genericReason;
    }
    const normalized = actionKey
      .trim()
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/\b\w/g, char => char.toUpperCase());
    if (normalized.length > 0) {
      return normalized;
    }
  }

  return 'Working';
}
