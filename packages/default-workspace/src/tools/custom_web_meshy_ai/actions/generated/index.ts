import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = [
  'login',
  'google_login_assist',
  'open_asset',
  'create_3d_from_text',
  'create_3d_from_image',
  'texture_with_images',
  'list_assets',
  'download_asset',
  'download_all_assets',
  'rig_humanoid',
] as const;

export const GENERATED_ACTION_HANDLERS = Object.fromEntries(
  GENERATED_ACTION_IDS.map(actionId => [actionId, runToolAction])
);
