import type { GeneratedActionHandler } from './types';
import { runSearchAction } from './search';

export const GENERATED_ACTION_IDS = ['search'] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  search: runSearchAction,
};
