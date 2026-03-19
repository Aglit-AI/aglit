import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runLoginAction } from './login';
import { runDownloadAction } from './download';

export const GENERATED_ACTION_IDS = ['open', 'login', 'download'] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  login: runLoginAction,
  download: runDownloadAction,
};
