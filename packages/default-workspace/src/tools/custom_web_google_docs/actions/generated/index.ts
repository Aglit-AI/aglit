import type { GeneratedActionHandler } from './types';
import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = [
  'docs.documents.batchUpdate',
  'docs.documents.create',
  'docs.documents.get',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = Object.fromEntries(
  GENERATED_ACTION_IDS.map(action => [action, runToolAction])
) as Record<string, GeneratedActionHandler>;
