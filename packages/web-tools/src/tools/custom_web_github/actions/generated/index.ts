import type { GeneratedActionHandler } from './types';
import { runCheckAuthAction } from './check-auth';
import { runStartOauthAction } from './start-oauth';
import { runCreatePrWithMediaAction } from './create-pr-with-media';

export const GENERATED_ACTION_IDS = ['check_auth', 'start_oauth', 'create_pr_with_media'] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  check_auth: runCheckAuthAction,
  start_oauth: runStartOauthAction,
  create_pr_with_media: runCreatePrWithMediaAction,
};
