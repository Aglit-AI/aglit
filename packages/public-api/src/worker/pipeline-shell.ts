import { pipelineShell as renderPipeline } from '@aglit-ai/pipeline-app/ui';

export function pipelineShell(nonce: string): string {
  return renderPipeline(nonce, []);
}
