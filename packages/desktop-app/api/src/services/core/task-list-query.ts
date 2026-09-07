export type TaskListQuery = {
  scope: string;
  rangeStart?: string;
  rangeEnd?: string;
  dateField?: 'activity' | 'created' | 'updated';
  status?: string;
  search?: string;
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
