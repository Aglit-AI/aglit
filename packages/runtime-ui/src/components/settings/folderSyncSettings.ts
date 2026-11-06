import type { RuntimeApi } from '@aglit-ai/types';

export const folderSyncStatusLabels = { sharing: 'Connected', pending: 'Waiting for first sync', syncing: 'Syncing', current: 'Current', paused: 'Paused', conflict: 'Concurrent edits need resolution', limited: 'Transfer limit reached', blocked: 'Needs attention' };
export const folderSyncConfiguration = (folder: RuntimeApi.FolderSyncFolderView): RuntimeApi.FolderSyncFolder => ({
  id: folder.id, name: folder.name, role: folder.role, enabled: folder.enabled, excludes: folder.excludes,
  ...(folder.team_id ? { team_id: folder.team_id } : {}),
  ...(folder.account_group_id ? { account_group_id: folder.account_group_id } : {}),
  ...(folder.role === 'share' ? { path: folder.path } : { source: folder.source }),
});
