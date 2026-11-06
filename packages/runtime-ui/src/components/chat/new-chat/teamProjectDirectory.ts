import type { RuntimeApi } from '@aglit-ai/types';

/** Only the already-authorized team runtime supplies these paths. */
export function teamProjectDirectories(settings: RuntimeApi.FolderSyncSettings) {
  if (settings.account_error) throw Error('Team projects are temporarily unavailable.');
  const seen = new Set<string>();
  return settings.folders.filter(folder => {
    if (!folder.account_group_id || typeof folder.local_path !== 'string' || !folder.local_path || folder.local_path.length > 4096 || /[\u0000\r\n]/.test(folder.local_path) || !/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(folder.local_path)) return false;
    if (seen.has(folder.local_path)) return false;
    seen.add(folder.local_path); return true;
  });
}
