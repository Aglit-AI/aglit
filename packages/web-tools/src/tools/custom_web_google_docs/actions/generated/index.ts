import type { GeneratedActionHandler } from './types';
import { runViewDocAction } from './view-doc';
import { runCreateDocAction } from './create-doc';
import { runUpdateDocAction } from './update-doc';
import { runUploadDocAction } from './upload-doc';
import { runDownloadDocAction } from './download-doc';
import { runSwitchAccountAction } from './switch-account';

export const GENERATED_ACTION_IDS = [
  'view_doc',
  'create_doc',
  'update_doc',
  'upload_doc',
  'download_doc',
  'switch_account',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  view_doc: runViewDocAction,
  create_doc: runCreateDocAction,
  update_doc: runUpdateDocAction,
  upload_doc: runUploadDocAction,
  download_doc: runDownloadDocAction,
  switch_account: runSwitchAccountAction,
};
