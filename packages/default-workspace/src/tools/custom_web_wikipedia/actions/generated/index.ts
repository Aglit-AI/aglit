import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = ['search'] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);
