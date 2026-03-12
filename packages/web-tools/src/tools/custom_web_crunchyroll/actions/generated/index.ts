import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runSearchAction } from './search';
import { runPlayAction } from './play';
import { runPlayOnTvAction } from './play-on-tv';
import { runPlayEpisodeOnTvAction } from './play-episode-on-tv';

export const GENERATED_ACTION_IDS = [
  'open',
  'search',
  'play',
  'play_on_tv',
  'play_episode_on_tv',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  search: runSearchAction,
  play: runPlayAction,
  play_on_tv: runPlayOnTvAction,
  play_episode_on_tv: runPlayEpisodeOnTvAction,
};
