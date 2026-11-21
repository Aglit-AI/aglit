export interface FolderSyncScope {

  employeeId: string;
  deviceId: string;
  ownerId: string;
}
export interface FolderSyncRecord {
  employeeId: string;
  scope: FolderSyncScope;
  folder: import('@aglit-ai/types').RuntimeApi.FolderSyncFolder;
}
export class FolderSyncCore {
  constructor(options: {
    profile: string; root?: string; layout?: import('./aglit-project-drive.cjs').AglitProjectDrive;
    authorize(scope: FolderSyncScope): Promise<void>;
    request(record: FolderSyncRecord, operation: 'exchange', input: unknown, authentication?: { challenge_id: string; code: string }): Promise<any>;
    connection(scope: FolderSyncScope, folderId: string): Promise<import('@aglit-ai/types').RuntimeApi.FolderSyncSource>;
    selectPeers?(record: FolderSyncRecord, peers: import('@aglit-ai/types').RuntimeApi.FolderSyncSource[]): Promise<import('@aglit-ai/types').RuntimeApi.FolderSyncSource[]>;
    onChange?: () => void;
    now?: () => number;
  });
  locations(employeeId: string, folderId: string): { base: string; source: string; state: string; blocks: string; recovery: string; logs: string; config: string; receipt: string };
  appliedProjectPath(record: FolderSyncRecord): Promise<string | null>;
  records(): Promise<FolderSyncRecord[]>;
  configure(scope: FolderSyncScope, folders: import('@aglit-ai/types').RuntimeApi.FolderSyncFolder[]): Promise<import('@aglit-ai/types').RuntimeApi.FolderSyncFolderView[]>;
  list(scope: FolderSyncScope): Promise<import('@aglit-ai/types').RuntimeApi.FolderSyncFolderView[]>;
  rebind(scope: FolderSyncScope, folderId: string, target: string): Promise<{source:string;recovery?:string}>;
  exchange(scope: FolderSyncScope, input: import('@aglit-ai/types').RuntimeApi.FolderSyncExchangeInput, sender?: string): Promise<import('@aglit-ai/types').RuntimeApi.FolderSyncExchange>;
  run(scope: FolderSyncScope, folderId: string, authentication?: { challenge_id: string; code: string }, resolvePaths?: string[]): Promise<void>;
  pauseForUpdate(): void;
  readonly activeTransfers: number;
  start(): void;
  stop(): void;
}
