import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runOpenWorkspaceAction } from './open-workspace';
import { runOpenChannelAction } from './open-channel';
import { runSearchAction } from './search';
import { runSendMessageAction } from './send-message';
import { runGetMessagesAction } from './get-messages';
import { runSearchThreadsAction } from './search-threads';
import { runSearchPrivateGroupsAction } from './search-private-groups';

export const GENERATED_ACTION_IDS = [
  'open',
  'open_workspace',
  'open_channel',
  'search',
  'send_message',
  'get_messages',
  'search_threads',
  'search_private_groups',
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
};
