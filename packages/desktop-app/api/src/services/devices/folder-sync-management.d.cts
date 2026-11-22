import type { RuntimeApi } from '@aglit-ai/types';
import type { FolderSyncRecord, FolderSyncScope } from './project-share-registry.cjs';
export function identityRecords(records: FolderSyncRecord[], scope: FolderSyncScope): FolderSyncRecord[];
export function managementRecords(records: FolderSyncRecord[], scope: FolderSyncScope, teamId?: string): FolderSyncRecord[];
export function configurationBatches(records: FolderSyncRecord[], scope: FolderSyncScope, folders: RuntimeApi.FolderSyncFolder[], config: (folder: RuntimeApi.FolderSyncFolder) => RuntimeApi.FolderSyncFolder, teamId?: string): { before: FolderSyncRecord[]; batches: { scope: FolderSyncScope; folders: RuntimeApi.FolderSyncFolder[] }[] };
