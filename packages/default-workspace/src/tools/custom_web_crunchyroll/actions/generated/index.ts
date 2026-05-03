import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = ['search', 'play', 'play_on_tv', 'play_episode_on_tv'] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);
