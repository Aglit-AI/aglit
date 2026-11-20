import { createFolderSyncCore } from 'aglit-shared-folder-sync-core';
import { filesystem, path, os, crypto, zlib, checkpoint, Buffer } from './adapters.mjs';
export async function createMobileFolderSyncEngine(options) {
  const fs = filesystem(options.storage);
  const execFile = async () => { const error = Error('Phone folders are inventoried directly'); error.code = 'ENOENT'; throw error; };
  const { FolderSyncCore } = createFolderSyncCore({ fs, path, os, crypto, zlib, checkpoint, execFile, Buffer });
  return new FolderSyncCore({ ...options, root: '/sync' });
}
