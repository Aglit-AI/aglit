import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = [
  'open_workspace',
  'view_my_issues',
  'search_issues',
  'open_issue',
  'open_project',
] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);
