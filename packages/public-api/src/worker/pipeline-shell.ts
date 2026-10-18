import { pipelineShell as renderPipeline } from '@aglit-ai/pipeline-app/ui';
import { pipelineCleanupCompleted, pipelineIndependentNativeHostBuild } from './pipeline-contract';
import { pipelinePageRoutes } from './pipeline-catalog';

export function pipelineShell(nonce: string): string {
  return renderPipeline(nonce, pipelineCleanupCompleted, pipelineIndependentNativeHostBuild, pipelinePageRoutes);
}
