import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runSearchAction } from './search';
import { runOpenSpaceAction } from './open-space';
import { runOpenPageAction } from './open-page';

export const GENERATED_ACTION_IDS = ['open', 'search', 'open_space', 'open_page'] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  search: runSearchAction,
  open_space: runOpenSpaceAction,
  open_page: runOpenPageAction,
};
