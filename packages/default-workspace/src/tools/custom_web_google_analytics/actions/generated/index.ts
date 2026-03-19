import type { GeneratedActionHandler } from './types';
import { runAskAction } from './ask';

export const GENERATED_ACTION_IDS = ['ask'] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  ask: runAskAction,
};
