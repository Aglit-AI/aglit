import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runLoginWithGoogleAction } from './login-with-google';
import { runSendMessageAction } from './send-message';

export const GENERATED_ACTION_IDS = ['open', 'login_with_google', 'send_message'] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  login_with_google: runLoginWithGoogleAction,
  send_message: runSendMessageAction,
};
