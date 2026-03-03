import type { AglitWidgetPrimitive } from '@aglit-ai/types';

import type { BaseListItem } from '../../components/layouts';

export type WidgetType = AglitWidgetPrimitive;

export interface WidgetListItem extends BaseListItem {
  widgetType: WidgetType;
  order: number;
}

export interface WidgetUpdatePayload {
  name: string;
  description: string;
  widgetType: WidgetType;
  order: number;
}

export const WIDGET_TYPE_OPTIONS: WidgetType[] = [
  'metric_tiles',
  'line_chart',
  'bar_chart',
  'csv_preview',
  'markdown_text',
];

export type WidgetTypeLabelKey =
  | 'widgetsManagement.types.metricTiles'
  | 'widgetsManagement.types.lineChart'
  | 'widgetsManagement.types.barChart'
  | 'widgetsManagement.types.csvPreview'
  | 'widgetsManagement.types.markdownText';

export const getWidgetTypeLabelKey = (type: WidgetType): WidgetTypeLabelKey => {
  switch (type) {
    case 'line_chart':
      return 'widgetsManagement.types.lineChart';
    case 'bar_chart':
      return 'widgetsManagement.types.barChart';
    case 'csv_preview':
      return 'widgetsManagement.types.csvPreview';
    case 'markdown_text':
      return 'widgetsManagement.types.markdownText';
    case 'metric_tiles':
    default:
      return 'widgetsManagement.types.metricTiles';
  }
};
