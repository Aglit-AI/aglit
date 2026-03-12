import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runLoginAction } from './login';
import { runGoogleLoginAssistAction } from './google-login-assist';
import { runOpenAssetAction } from './open-asset';
import { runCreate3dFromTextAction } from './create-3d-from-text';
import { runCreate3dFromImageAction } from './create-3d-from-image';
import { runTextureWithImagesAction } from './texture-with-images';
import { runListAssetsAction } from './list-assets';
import { runDownloadAssetAction } from './download-asset';
import { runDownloadAllAssetsAction } from './download-all-assets';
import { runRigHumanoidAction } from './rig-humanoid';

export const GENERATED_ACTION_IDS = [
  'open',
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

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  open: runOpenAction,
  login: runLoginAction,
  google_login_assist: runGoogleLoginAssistAction,
  open_asset: runOpenAssetAction,
  create_3d_from_text: runCreate3dFromTextAction,
  create_3d_from_image: runCreate3dFromImageAction,
  texture_with_images: runTextureWithImagesAction,
  list_assets: runListAssetsAction,
  download_asset: runDownloadAssetAction,
  download_all_assets: runDownloadAllAssetsAction,
  rig_humanoid: runRigHumanoidAction,
};
