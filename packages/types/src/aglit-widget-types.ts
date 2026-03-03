import type { WidgetDataDocument, WidgetMediaItem, WidgetStatus } from './generated/tool-schemas';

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

export type AglitWidgetStatus = WidgetStatus;

export type AglitWidgetMediaType = NonNullable<WidgetMediaItem['type']>;

export type AglitWidgetMediaItem = WidgetMediaItem;

export type AglitWidgetDataDocument = WidgetDataDocument;
