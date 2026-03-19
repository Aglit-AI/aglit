import type { GeneratedActionHandler } from './types';
import { runCheckLoginAction } from './check-login';
import { runMetaLoginAssistAction } from './meta-login-assist';
import { runOpenProfileAction } from './open-profile';
import { runSendMessageAction } from './send-message';

export const GENERATED_ACTION_IDS = [
  'check_login',
  'meta_login_assist',
  'open_profile',
  'send_message',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  check_login: runCheckLoginAction,
  meta_login_assist: runMetaLoginAssistAction,
  open_profile: runOpenProfileAction,
  send_message: runSendMessageAction,
};
