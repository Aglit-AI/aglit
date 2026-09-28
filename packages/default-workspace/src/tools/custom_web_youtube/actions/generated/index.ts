import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = [
  'search',
  'play',
  'get_transcription',
  'list_watch_history',
] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);
