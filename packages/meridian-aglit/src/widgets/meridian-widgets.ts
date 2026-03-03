import type { AglitWidgetDefinition } from '@aglit-ai/types';

export const MERIDIAN_WIDGETS: AglitWidgetDefinition[] = [
  {
    id: 'meridian-feature-tests-widget',
    name: 'Latest QA Report',
    description: 'Most recent Meridian QA smoke-test report with deep links and screenshots.',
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
