import type { GeneratedActionHandler } from './types';
import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = [
  'slides.presentations.batchUpdate',
  'slides.presentations.create',
  'slides.presentations.get',
  'slides.presentations.pages.get',
  'slides.presentations.pages.getThumbnail',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = Object.fromEntries(
  GENERATED_ACTION_IDS.map(action => [action, runToolAction])
) as Record<string, GeneratedActionHandler>;
