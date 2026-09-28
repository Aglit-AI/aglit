import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = [
  'view_calendar',
  'view_day',
  'view_week',
  'view_month',
  'search_events',
  'create_event',
  'switch_account',
] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);
