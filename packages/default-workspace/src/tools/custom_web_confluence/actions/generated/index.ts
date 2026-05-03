import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = ['search', 'open_space', 'open_page'] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);
