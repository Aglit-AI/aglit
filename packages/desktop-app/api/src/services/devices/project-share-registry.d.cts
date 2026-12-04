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
export class ProjectShareRegistry {
  constructor(options: {
    mounts?: import('./project-smb-mounts').ProjectSmbMounts;
    profile: string; root?: string; layout?: import('./aglit-project-drive.cjs').AglitProjectDrive;
    authorize(scope: FolderSyncScope): Promise<void>;
    onChange?: () => void;
    now?: () => number;
  });
  locations(employeeId: string, folderId: string): { base: string; source: string; state: string; blocks: string; recovery: string; logs: string; config: string; receipt: string };
  appliedProjectPath(record: FolderSyncRecord): Promise<string | null>;
  registeredFolder(employeeId: string, folderId: string): Promise<FolderSyncRecord>;
  records(): Promise<FolderSyncRecord[]>;
  configure(scope: FolderSyncScope, folders: import('@aglit-ai/types').RuntimeApi.FolderSyncFolder[]): Promise<import('@aglit-ai/types').RuntimeApi.FolderSyncFolderView[]>;
  list(scope: FolderSyncScope): Promise<import('@aglit-ai/types').RuntimeApi.FolderSyncFolderView[]>;
  rebind(scope: FolderSyncScope, folderId: string, target: string): Promise<{source:string;recovery?:string}>;
  run(scope: FolderSyncScope, folderId: string, authentication?: { challenge_id: string; code: string }, resolvePaths?: string[], foreground?: boolean): Promise<void>;
  pauseForUpdate(): void;
  readonly activeTransfers: number;
  start(): void;
  stop(): void;
}
