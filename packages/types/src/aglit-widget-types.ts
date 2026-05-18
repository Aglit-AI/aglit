export type AglitWidgetPrimitive =
  | 'line_chart'
  | 'bar_chart'
  | 'csv_preview'
  | 'metric_tiles'
  | 'markdown_text';

export interface AglitWidgetDefinition {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  primitive: AglitWidgetPrimitive;
  dataFilePath: string;
  updateTaskId?: string;
  refreshIntervalMinutes?: number;
  staleAfterMinutes?: number;
  order?: number;
  enabled?: boolean;
  tags?: string[];
}

export type AglitWidgetStatus = 'idle' | 'loading' | 'ready' | 'stale' | 'error';

export type AglitWidgetMediaType = 'image' | 'video' | 'audio' | 'file' | 'link';

export interface AglitWidgetMediaItem {
  type?: AglitWidgetMediaType;
  url?: string;
  path?: string;
  title?: string;
  description?: string;
  mimeType?: string;
  alt?: string;
  [key: string]: unknown;
}

export interface AglitWidgetDataDocument {
  schemaVersion?: string;
  status?: AglitWidgetStatus;
  title?: string;
  subtitle?: string;
  summary?: string;
  updatedAt?: string;
  media?: AglitWidgetMediaItem[];
  data?: unknown;
  rows?: Array<Record<string, unknown>>;
  metrics?: Array<Record<string, unknown>>;
  markdown?: string;
  error?: string;
  [key: string]: unknown;
}
