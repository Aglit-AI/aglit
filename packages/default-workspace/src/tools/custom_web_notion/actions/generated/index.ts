import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = [
  'search',
  'open_page',
  'new_page',
  'google_login_assist',
] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);
