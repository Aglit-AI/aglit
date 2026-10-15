import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = [
  'login',
  'open_asset',
  'create_3d_from_text',
  'create_3d_from_image',
  'texture_with_images',
  'list_assets',
  'download_asset',
  'download_all_assets',
  'rig_humanoid',
  'meshy_check_balance',
  'meshy_text_to_image',
  'meshy_image_to_image',
  'meshy_text_to_3d',
  'meshy_image_to_3d',
  'meshy_text_to_3d_refine',
  'meshy_multi_image_to_3d',
  'meshy_remesh',
  'meshy_retexture',
  'meshy_rig',
  'meshy_animate',
  'meshy_get_task_status',
  'meshy_list_tasks',
  'meshy_cancel_task',
  'meshy_download_model',
  'meshy_list_models',
  'meshy_send_to_slicer',
  'meshy_analyze_printability',
  'meshy_repair_printability',
  'meshy_process_multicolor',
] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);
