import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runOpenInboxAction } from './open-inbox';
import { runOpenSentAction } from './open-sent';
import { runOpenDraftsAction } from './open-drafts';
import { runOpenStarredAction } from './open-starred';
import { runComposeAction } from './compose';
import { runComposeEmailAction } from './compose-email';
import { runSendEmailAction } from './send-email';
import { runAttachFileAction } from './attach-file';
import { runListMessagesAction } from './list-messages';
import { runSearchAction } from './search';
import { runSearchMessagesAction } from './search-messages';
import { runReadThreadAction } from './read-thread';
import { runDraftReplyAction } from './draft-reply';
import { runSwitchAccountAction } from './switch-account';
import { runGoogleLoginAssistAction } from './google-login-assist';

export const GENERATED_ACTION_IDS = [
  'open',
  'open_inbox',
  'open_sent',
  'open_drafts',
  'open_starred',
  'compose',
  'compose_email',
  'send_email',
  'attach_file',
  'list_messages',
  'search',
  'search_messages',
  'read_thread',
  'draft_reply',
  'switch_account',
  'google_login_assist',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  open_inbox: runOpenInboxAction,
  open_sent: runOpenSentAction,
  open_drafts: runOpenDraftsAction,
  open_starred: runOpenStarredAction,
  compose: runComposeAction,
  compose_email: runComposeEmailAction,
  send_email: runSendEmailAction,
  attach_file: runAttachFileAction,
  list_messages: runListMessagesAction,
  search: runSearchAction,
  search_messages: runSearchMessagesAction,
  read_thread: runReadThreadAction,
  draft_reply: runDraftReplyAction,
  switch_account: runSwitchAccountAction,
  google_login_assist: runGoogleLoginAssistAction,
};
