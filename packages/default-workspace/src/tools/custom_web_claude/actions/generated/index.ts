import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runAskAction } from './ask';
import { runSearchConversationsAction } from './search-conversations';
import { runNewChatAction } from './new-chat';
import { runOpenSettingsAction } from './open-settings';
import { runGoogleLoginAssistAction } from './google-login-assist';

export const GENERATED_ACTION_IDS = [
  'open',
  'ask',
  'search_conversations',
  'new_chat',
  'open_settings',
  'google_login_assist',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  ask: runAskAction,
  search_conversations: runSearchConversationsAction,
  new_chat: runNewChatAction,
  open_settings: runOpenSettingsAction,
  google_login_assist: runGoogleLoginAssistAction,
};
