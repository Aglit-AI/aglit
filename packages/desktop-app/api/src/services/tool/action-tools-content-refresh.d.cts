export interface ActionToolsRefreshResult {
  applied: boolean;
  changedEntries: string[];
  sourceHash: string;
  installedHash: string;
  conflicts: string[];
  backupPath?: string;
}

export interface RefreshOptions {
  sourceRoot: string;
  targetRoot: string;
  backupRoot: string;
  expectedTargetHash?: string;
  provenance: string;
  dryRun?: boolean;
}

export function fingerprintActionToolsDirectory(root: string): string;
export function refreshActionToolsContent(options: RefreshOptions): ActionToolsRefreshResult;
