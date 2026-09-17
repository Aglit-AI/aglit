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
  p1_employee: {
    list: 'Listing employees',
    get: 'Getting an employee task',
    get_run: 'Getting an employee task run',
    list_runs: 'Listing employee task runs',
    continue: 'Following up with an employee',
  },
  p1_todo: {
    add: 'Adding todo',
    mark_done: 'Completing a todo',
    view: 'Listing todos',
  },
};

const MAX_EXPLICIT_TOOL_REASON_LENGTH = 160;

/** Preserve a model-supplied presentation reason when present, with a bounded single-line value. */
export function buildPresentationToolReason(
  explicitReason: unknown,
  actionType: string,
  meta: Record<string, any> = {}
): string {
  if (typeof explicitReason === 'string') {
    const normalized = explicitReason
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      // UI mirroring is transport context, never a user-facing explanation of the
      // action. Never expose it in timeline pills, approvals, or notifications.
      .replace(/^UI\s+Mirror\s*:\s*/i, '')
      .trim();
    if (normalized.length > 0) {
      return normalized.slice(0, MAX_EXPLICIT_TOOL_REASON_LENGTH).trimEnd();
    }
  }

  return buildDefaultToolReason(actionType, meta);
}

/** Build a bounded presentation label from the canonical action. */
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
