const DEFAULT_TASK_LIST_LIMIT = 50;
const MAX_TASK_LIST_LIMIT = 100;
const TASK_LIST_CURSOR_PREFIX = 'offset:';

export const prioritizeTaskList = <T>(
  items: T[],
  getPriority: (item: T) => number
): T[] =>
  items
    .map((item, index) => ({ item, index, priority: getPriority(item) }))
    .sort((a, b) => a.priority - b.priority || a.index - b.index)
    .map(({ item }) => item);

export class InvalidTaskListCursorError extends Error {
  constructor() {
    super('Invalid task list cursor. Use nextCursor from a prior list result.');
    this.name = 'InvalidTaskListCursorError';
  }
}

export const paginateTaskList = <T>(
  items: T[],
  options: { limit?: unknown; cursor?: unknown }
): {
  page: T[];
  total: number;
  hasMore: boolean;
  nextCursor?: string;
} => {
  let offset = 0;
  if (options.cursor !== undefined && options.cursor !== null && options.cursor !== '') {
    if (typeof options.cursor !== 'string' || !options.cursor.startsWith(TASK_LIST_CURSOR_PREFIX)) {
      throw new InvalidTaskListCursorError();
    }
    offset = Number(options.cursor.slice(TASK_LIST_CURSOR_PREFIX.length));
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new InvalidTaskListCursorError();
    }
  }

  const requestedLimit =
    typeof options.limit === 'number' && Number.isFinite(options.limit)
      ? Math.floor(options.limit)
      : DEFAULT_TASK_LIST_LIMIT;
  const limit = Math.min(MAX_TASK_LIST_LIMIT, Math.max(1, requestedLimit));
  const page = items.slice(offset, offset + limit);
  const total = items.length;
  const hasMore = offset + page.length < total;

  return {
    page,
    total,
    hasMore,
    ...(hasMore ? { nextCursor: `${TASK_LIST_CURSOR_PREFIX}${offset + page.length}` } : {}),
  };
};
