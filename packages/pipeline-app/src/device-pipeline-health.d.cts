export interface PipelineHealth {
  lease: 'held' | 'unheld' | 'missing' | 'unknown';
  catalogStatus: 'available' | 'missing' | 'unavailable';
  incomplete: boolean;
  lastError?: string;
  repositories: {
    id: string;
    branch: string | null;
    sourceCommit: string | null;
    lastCheckedAt: string | null;
    hasError: boolean;
  }[];
  pipelines: {
    id: string;
    name: string | null;
    packagePath: string | null;
    status: string | null;
    waitReason: string | null;
    hasError: boolean;
  }[];
  steps: {
    pipelineId: string;
    runId: string;
    stepId: string;
    status: 'running' | 'pending' | 'interrupted';
    waitReason: string | null;
    startedAt: string | null;
  }[];
}

export function readPipelineHealth(stateRoot: string): Promise<PipelineHealth>;
