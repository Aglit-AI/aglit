import type { GeneratedActionHandler } from './types';
import { runOpenWorkspaceAction } from './open-workspace';
import { runOpenChannelAction } from './open-channel';
import { runSearchAction } from './search';

export const GENERATED_ACTION_IDS = ['open_workspace', 'open_channel', 'search'] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open_workspace: runOpenWorkspaceAction,
  open_channel: runOpenChannelAction,
  search: runSearchAction,
};
