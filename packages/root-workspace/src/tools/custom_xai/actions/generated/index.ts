import { runXaiAction } from './impl';

export const GENERATED_ACTION_IDS = [
  'xai_generate_video',
  'xai_image_to_video',
  'xai_reference_to_video',
  'xai_edit_video',
  'xai_extend_video',
  'xai_get_video_status',
] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runXaiAction])
);
