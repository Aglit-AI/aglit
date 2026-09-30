import type { GeneratedActionHandler } from './types';
import { runSunoApiAction } from './suno-api';

export const GENERATED_ACTION_IDS = [
  'api_check_billing',
  'api_list_songs',
  'api_get_clip',
  'api_proxy_request',
  'api_generate_lyrics',
  'api_upload_audio',
  'api_generate_song',
  'api_generate_from_audio',
  'api_cover_song',
  'api_extend_song',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  api_check_billing: runSunoApiAction,
  api_list_songs: runSunoApiAction,
  api_get_clip: runSunoApiAction,
  api_proxy_request: runSunoApiAction,
  api_generate_lyrics: runSunoApiAction,
  api_upload_audio: runSunoApiAction,
  api_generate_song: runSunoApiAction,
  api_generate_from_audio: runSunoApiAction,
  api_cover_song: runSunoApiAction,
  api_extend_song: runSunoApiAction,
};
