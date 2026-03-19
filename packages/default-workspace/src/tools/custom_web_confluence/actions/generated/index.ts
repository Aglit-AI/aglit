import type { GeneratedActionHandler } from './types';
import { runSearchAction } from './search';
import { runOpenSpaceAction } from './open-space';
import { runOpenPageAction } from './open-page';

export const GENERATED_ACTION_IDS = ['search', 'open_space', 'open_page'] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  search: runSearchAction,
  open_space: runOpenSpaceAction,
  open_page: runOpenPageAction,
};
