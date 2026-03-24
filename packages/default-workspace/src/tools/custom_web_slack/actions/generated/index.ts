import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runOpenWorkspaceAction } from './open-workspace';
import { runOpenChannelAction } from './open-channel';
import { runSearchAction } from './search';
import { runSendMessageAction } from './send-message';
import { runGetMessagesAction } from './get-messages';
import { runSearchThreadsAction } from './search-threads';
import { runSearchPrivateGroupsAction } from './search-private-groups';
import { runApplicationCreateAction } from './application-create';
import { runSetupSlackTriggerAction } from './setup-slack-trigger';
import { runDiscoverSlackCredentialsAction } from './discover-slack-credentials';

export const GENERATED_ACTION_IDS = [
  'open',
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

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  open_workspace: runOpenWorkspaceAction,
  open_channel: runOpenChannelAction,
  search: runSearchAction,
  send_message: runSendMessageAction,
  get_messages: runGetMessagesAction,
  search_threads: runSearchThreadsAction,
  search_private_groups: runSearchPrivateGroupsAction,
  application_create: runApplicationCreateAction,
  setup_slack_trigger: runSetupSlackTriggerAction,
  discover_slack_credentials: runDiscoverSlackCredentialsAction,
  // Back-compat aliases
  configure_socket_mode: runSetupSlackTriggerAction,
  discover_socket_mode: runDiscoverSlackCredentialsAction,
  setup_socket_mode_trigger: runSetupSlackTriggerAction,
  socket_mode_discover_fields: runDiscoverSlackCredentialsAction,
};
