import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runSearchAction } from './search';
import { runPlayAction } from './play';
import { runGetTranscriptionAction } from './get-transcription';
import { runGoogleLoginAssistAction } from './google-login-assist';
import { runListWatchHistoryAction } from './list-watch-history';

export const GENERATED_ACTION_IDS = [
  'open',
  'search',
  'play',
  'get_transcription',
  'google_login_assist',
  'list_watch_history',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  search: runSearchAction,
  play: runPlayAction,
  get_transcription: runGetTranscriptionAction,
  google_login_assist: runGoogleLoginAssistAction,
  list_watch_history: runListWatchHistoryAction,
};
