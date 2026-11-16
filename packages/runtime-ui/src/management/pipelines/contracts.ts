/** Closed page metadata; configured native pipelines supply their own steps. */
export type PipelinePageRoute = { name: string; description: string; packageName?: string; pipelineId?: string; path: string; aliases: string[] };

/** Browser projection of the owning device's p1_pipeline list response. */
export type PipelineRunnerActivityView = {
  id: string;
  runnerName: string;
  packagePath?: string;
  nodeKey: string;
  sourceCommit: string;
  kind: 'agent' | 'command';
  status: 'preparing' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'interrupted';
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  executionStarted: boolean;
  closureConfirmed: boolean;
};
