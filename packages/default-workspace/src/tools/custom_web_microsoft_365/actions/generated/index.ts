import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runSearchAction } from './search';
import { runOpenItemAction } from './open-item';
import { runCreateDocumentAction } from './create-document';
import { runSendEmailAction } from './send-email';
import { runScheduleMeetingAction } from './schedule-meeting';
import { runMicrosoftLoginAssistAction } from './microsoft-login-assist';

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
  open: runOpenAction,
  search: runSearchAction,
  open_item: runOpenItemAction,
  create_document: runCreateDocumentAction,
  send_email: runSendEmailAction,
  schedule_meeting: runScheduleMeetingAction,
  microsoft_login_assist: runMicrosoftLoginAssistAction,
};
