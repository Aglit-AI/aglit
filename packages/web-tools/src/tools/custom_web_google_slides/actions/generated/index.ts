import type { GeneratedActionHandler } from './types';
import { runViewPresentationAction } from './view-presentation';
import { runCreatePresentationAction } from './create-presentation';
import { runUpdatePresentationAction } from './update-presentation';
import { runUploadPresentationAction } from './upload-presentation';
import { runDownloadPresentationAction } from './download-presentation';
import { runSwitchAccountAction } from './switch-account';

export const GENERATED_ACTION_IDS = [
  'view_presentation',
  'create_presentation',
  'update_presentation',
  'upload_presentation',
  'download_presentation',
  'switch_account',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  view_presentation: runViewPresentationAction,
  create_presentation: runCreatePresentationAction,
  update_presentation: runUpdatePresentationAction,
  upload_presentation: runUploadPresentationAction,
  download_presentation: runDownloadPresentationAction,
  switch_account: runSwitchAccountAction,
};
