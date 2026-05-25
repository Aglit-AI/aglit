import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = [
  'check_login',
  'list_posts',
  'create_post',
] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);
