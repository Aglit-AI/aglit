import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = ['view_projects', 'search_issues', 'open_issue'] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);
