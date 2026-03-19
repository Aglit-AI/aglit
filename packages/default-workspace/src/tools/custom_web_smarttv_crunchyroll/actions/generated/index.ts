import type { GeneratedActionHandler } from './types';
import { runDiscoverAction } from './discover';
import { runLaunchAction } from './launch';
import { runPlayAction } from './play';
import { runMacroAction } from './macro';

export const GENERATED_ACTION_IDS = ['discover', 'launch', 'play', 'macro'] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  discover: runDiscoverAction,
  launch: runLaunchAction,
  play: runPlayAction,
  macro: runMacroAction,
};
