export interface FolderSyncScope {
  employeeId: string;
  agentId: string;
  deviceId: string;
  ownerId: string;
  workspaceId?: string;
}
export interface FolderSyncRecord {
  employeeId: string;
  scope: FolderSyncScope;
  folder: import('@aglit-ai/types').RuntimeApi.FolderSyncFolder;
}
export class FolderSyncCore {
  constructor(options: {
    profile: string; root?: string;
    authorize(scope: FolderSyncScope): Promise<void>;
    request(record: FolderSyncRecord, operation: 'manifest' | 'blocks', input: unknown, authentication?: { challenge_id: string; code: string }): Promise<any>;
    now?: () => number;
  });
  locations(employeeId: string, folderId: string): { base: string; source: string; state: string; recovery: string; logs: string; config: string; receipt: string };
  records(): Promise<FolderSyncRecord[]>;
  configure(scope: FolderSyncScope, folders: import('@aglit-ai/types').RuntimeApi.FolderSyncFolder[]): Promise<import('@aglit-ai/types').RuntimeApi.FolderSyncFolderView[]>;
  list(scope: FolderSyncScope): Promise<import('@aglit-ai/types').RuntimeApi.FolderSyncFolderView[]>;
  manifest(scope: FolderSyncScope, input: import('@aglit-ai/types').RuntimeApi.FolderSyncManifestInput): Promise<import('@aglit-ai/types').RuntimeApi.FolderSyncManifest>;
  blocks(scope: FolderSyncScope, input: import('@aglit-ai/types').RuntimeApi.FolderSyncBlocksInput): Promise<import('@aglit-ai/types').RuntimeApi.FolderSyncBlocks>;
  run(scope: FolderSyncScope, folderId: string, authentication?: { challenge_id: string; code: string }): Promise<void>;
  start(): void;
  stop(): void;
}
