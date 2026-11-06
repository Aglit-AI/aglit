import type { RuntimeApi } from '@aglit-ai/types';
import type { FolderSyncRecord, FolderSyncScope } from './folder-sync-core.cjs';
export function folderWorkspace(record: FolderSyncRecord): string | undefined;
export function managementRecords(records: FolderSyncRecord[], scope: FolderSyncScope): FolderSyncRecord[];
export function configurationBatches(records: FolderSyncRecord[], scope: FolderSyncScope, folders: RuntimeApi.FolderSyncFolder[], config: (folder: RuntimeApi.FolderSyncFolder) => RuntimeApi.FolderSyncFolder): { before: FolderSyncRecord[]; batches: { scope: FolderSyncScope; folders: RuntimeApi.FolderSyncFolder[] }[] };
