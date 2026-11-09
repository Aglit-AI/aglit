import type { RuntimeApi } from '@aglit-ai/types';

export const folderSyncStatusLabels = { sharing: 'Connected', pending: 'Waiting for first sync', syncing: 'Syncing', current: 'Current', paused: 'Paused', conflict: 'Concurrent edits need resolution', limited: 'Transfer limit reached', blocked: 'Needs attention' };
export const folderSyncConfiguration = (folder: RuntimeApi.FolderSyncFolderView): RuntimeApi.FolderSyncFolder => ({
  id: folder.id, name: folder.name, role: folder.role, enabled: folder.enabled, excludes: folder.excludes,
  ...(folder.team_id ? { team_id: folder.team_id } : {}),
  ...(folder.account_group_id ? { account_group_id: folder.account_group_id } : {}),
  ...(folder.role === 'share' ? { path: folder.path } : { source: folder.source }),
});

/** Only existing capacity failures trigger a storage warning; transport errors do not. */
export const folderSyncNeedsSpace = (message?: string) => !!message && /\b(?:ENOSPC|NSFileWriteOutOfSpaceError)\b|^Insufficient disk headroom(?: for synchronization state| for recovery)?$|^Not enough (?:free )?space to (?:save this file|import this project|preserve the original project) safely$/i.test(message);
export const folderSyncSpaceWarning = 'Not enough free space on this device to sync this project. Free up storage; syncing will retry automatically.';
