import type { GeneratedActionHandler } from './types';
import { runSearchAction } from './search';
import { runPlayAction } from './play';
import { runAlwaysPlayAction } from './always-play';
import { runStopAlwaysPlayAction } from './stop-always-play';

export const GENERATED_ACTION_IDS = ['search', 'play', 'always_play', 'stop_always_play'] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  search: runSearchAction,
  play: runPlayAction,
  always_play: runAlwaysPlayAction,
  stop_always_play: runStopAlwaysPlayAction,
};
