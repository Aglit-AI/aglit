import type { GeneratedActionHandler } from './types';
import { runViewInboxAction } from './view-inbox';
import { runViewSentAction } from './view-sent';
import { runViewDraftsAction } from './view-drafts';
import { runViewStarredAction } from './view-starred';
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
  'view_inbox',
  'view_sent',
  'view_drafts',
  'view_starred',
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
  view_inbox: runViewInboxAction,
  view_sent: runViewSentAction,
  view_drafts: runViewDraftsAction,
  view_starred: runViewStarredAction,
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
