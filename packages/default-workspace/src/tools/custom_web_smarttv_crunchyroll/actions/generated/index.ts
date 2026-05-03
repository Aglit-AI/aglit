import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = ['discover', 'launch', 'play', 'macro'] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);
