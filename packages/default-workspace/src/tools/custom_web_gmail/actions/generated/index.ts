import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = [
  'view_inbox',
  'view_sent',
  'view_drafts',
  'view_starred',
  'compose',
  'compose_email',
  'send_email',
  'attach_file',
  'list_messages',
  'search',
  'search_messages',
  'read_thread',
  'draft_reply',
  'switch_account',
  'google_login_assist',
] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);
