import type { AglitWidgetDefinition } from '@aglit-ai/types';

export const MERIDIAN_WIDGETS: AglitWidgetDefinition[] = [
  {
    id: 'meridian-feature-tests-widget',
    name: 'Meridian Feature Tests',
    description: 'Latest Meridian smoke-test results in table form.',
    primitive: 'csv_preview',
    dataFilePath: 'runtime://widgets/meridian-feature-tests.json',
    updateTaskId: 'meridian-smoke-test-on-demand',
    refreshIntervalMinutes: 30,
    staleAfterMinutes: 120,
    order: 30,
    enabled: true,
    tags: ['meridian', 'table', 'smoke-test', 'features'],
  },
];
