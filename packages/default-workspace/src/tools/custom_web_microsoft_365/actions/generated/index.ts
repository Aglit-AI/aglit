import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = [
  'search',
  'open_item',
  'create_document',
  'send_email',
  'schedule_meeting',
  'microsoft_login_assist',
] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);
