declare module 'virtual:aglit-mobile-folder-sync' {
  import type { RuntimeApi } from '@aglit-ai/types';
  export type MobileFolderSyncScope = {  employeeId: string; deviceId: string; ownerId: string; workspaceId?: string };
  export type MobileFolderSyncRecord = { employeeId: string; scope: MobileFolderSyncScope; folder: RuntimeApi.FolderSyncFolder };
  export interface MobileFolderSyncEngine {
    records(): Promise<MobileFolderSyncRecord[]>;
    list(scope: MobileFolderSyncScope): Promise<RuntimeApi.FolderSyncFolderView[]>;
    configure(scope: MobileFolderSyncScope, folders: RuntimeApi.FolderSyncFolder[]): Promise<RuntimeApi.FolderSyncFolderView[]>;
    run(scope: MobileFolderSyncScope, folderId: string, authentication?: { challenge_id: string; code: string }, resolvePaths?: string[]): Promise<void>;
    stop(): void;
  }
  export function createMobileFolderSyncEngine(options: {
    profile: string;
    storage(input: unknown): Promise<unknown>;
    authorize(scope: MobileFolderSyncScope): Promise<void>;
    request(record: MobileFolderSyncRecord, operation: 'exchange', input: RuntimeApi.FolderSyncExchangeInput, authentication?: { challenge_id: string; code: string }): Promise<RuntimeApi.FolderSyncExchange>;
  }): Promise<MobileFolderSyncEngine>;
}
