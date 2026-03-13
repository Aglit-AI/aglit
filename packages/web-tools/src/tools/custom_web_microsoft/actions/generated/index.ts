import type { GeneratedActionHandler } from './types';
import { runCreateDocumentAction } from './create-document';
import { runOpenAction } from './open';
import { runOpenItemAction } from './open-item';
import { runScheduleMeetingAction } from './schedule-meeting';
import { runSearchAction } from './search';
import { runSendEmailAction } from './send-email';

export const GENERATED_ACTION_IDS = [
  'open',
  'search',
  'open_item',
  'create_document',
  'send_email',
  'schedule_meeting',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  search: runSearchAction,
  open_item: runOpenItemAction,
  create_document: runCreateDocumentAction,
  send_email: runSendEmailAction,
  schedule_meeting: runScheduleMeetingAction,
};
