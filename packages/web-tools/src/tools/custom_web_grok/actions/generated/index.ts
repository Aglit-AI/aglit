import type { GeneratedActionHandler } from './types';
import { runLoginWithGoogleAction } from './login-with-google';
import { runSendMessageAction } from './send-message';
import { runImagineAction } from './imagine';

export const GENERATED_ACTION_IDS = [
  'login_with_google',
  'send_message',
  'imagine',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  login_with_google: runLoginWithGoogleAction,
  send_message: runSendMessageAction,
  imagine: runImagineAction,
};
