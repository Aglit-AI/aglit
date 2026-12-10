export type TaskListQuery = {
  scope: string;
  rangeStart?: string;
  rangeEnd?: string;
  dateField?: 'activity' | 'created' | 'updated';
  status?: string;
  search?: string;
  category?: string;
  model?: string;
  assignee?: string;
  defaultAssignee?: string;
  sort?: string;
  modelRates?: Record<string, readonly [number, number, number]>;
  usageMetrics?: Record<string, number>;
  prioritizeActionable?: boolean;
  limit?: number;
  cursor?: string;
};

export type TaskListPage<T> = {
  page: T[];
  total: number;
  hasMore: boolean;
  nextCursor?: string;
};
