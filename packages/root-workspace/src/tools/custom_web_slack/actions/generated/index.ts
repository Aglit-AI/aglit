import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = [
  'open_workspace',
  'open_channel',
  'search',
  'send_message',
  'get_messages',
  'search_threads',
  'search_private_groups',
  'application_create',
  'setup_slack_trigger',
  'discover_slack_credentials',
] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);
