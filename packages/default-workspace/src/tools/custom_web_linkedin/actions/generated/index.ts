import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = [
  'view_feed',
  'view_post',
  'view_messages',
  'send_message',
] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);
