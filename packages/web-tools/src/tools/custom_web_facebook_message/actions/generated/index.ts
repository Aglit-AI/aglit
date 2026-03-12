import type { GeneratedActionHandler } from './types';
import { runOpenProfileAction } from './open-profile';
import { runSendMessageAction } from './send-message';

export const GENERATED_ACTION_IDS = ['open_profile', 'send_message'] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open_profile: runOpenProfileAction,
  send_message: runSendMessageAction,
};
