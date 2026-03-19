import type { GeneratedActionHandler } from './types';
import { runLoginAction } from './login';
import { runDownloadAction } from './download';

export const GENERATED_ACTION_IDS = ['login', 'download'] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  login: runLoginAction,
  download: runDownloadAction,
};
