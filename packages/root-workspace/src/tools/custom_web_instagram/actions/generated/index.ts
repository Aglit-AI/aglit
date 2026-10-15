import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = [
  'check_login',
  'meta_login_assist',
  'list_posts',
  'create_post',
  'send_message',
] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);
