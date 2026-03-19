import type { GeneratedActionHandler } from './types';
import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = [
  'open',
  'search',
  'open_item',
  'create_document',
  'send_email',
  'schedule_meeting',
  'microsoft_login_assist',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runToolAction,
  search: runToolAction,
  open_item: runToolAction,
  create_document: runToolAction,
  send_email: runToolAction,
  schedule_meeting: runToolAction,
  microsoft_login_assist: runToolAction,
};
