import { GENERATED_PUBLIC_API_ROUTE_SPECS } from '@aglit-ai/public-api-client/generated-routes';
import { managementComponents, managementDocument } from '@aglit-ai/shared-ui/management';
import { pipelineBrowser } from './browser';
import type { PipelinePageRoute } from './contracts';
import { appStyle, stageActivityStyle } from './styles';
export type { PipelinePageRoute } from './contracts';

/** The authenticated API supplies the closed package page catalog. */
export function pipelineShell(nonce: string, pageRoutes: PipelinePageRoute[]): string {
  const specs = GENERATED_PUBLIC_API_ROUTE_SPECS;
  const external = (key: keyof typeof specs) => (specs[key].target === 'api' ? '/api' : '') + specs[key].pathTemplate;
  const routes = { pipelines: external('/pipeline/pipelines'), runs: external('/pipeline/runs'), run: external('/pipeline/runs/:runId'), logs: external('/pipeline/runs/:runId/steps/:attemptId/logs'), archived: external('/pipeline/archived-history'), packageCdGate: external('/pipeline/package-cd/gates'), packageCdRecovery: external('/pipeline/package-cd/recovery'), packageCdBuild: external('/pipeline/package-cd/build-current'), nativeBuildSource: external('/pipeline/commits'), nativeBuildCommand: external('/pipeline/commands'), nativeBuildJobs: external('/pipeline') };
  return managementDocument(nonce, {
    title: 'Aglit Pipelines', favicon: 'pipelines', breadcrumbs: true,
    headingHtml: '<a id="pipeline-back" href="https://pipelines.aglit.ai/" hidden>Pipelines</a><span id="pipeline-breadcrumb-separator" class="breadcrumb-separator" aria-hidden="true" hidden>/</span><span id="pipeline-title" aria-current="page">Pipelines</span> <span id="cd-badge" class="status cd-badge" hidden></span>',
    descriptionHtml: '<span id="pipeline-description" hidden></span>',
    refreshHtml: '<button id="refresh" type="button" hidden>Refresh</button>', initialStatus: '', style: appStyle + stageActivityStyle,
    bodyHtml: '<div id="pipeline-list"></div><section id="pipeline-detail" aria-label="Pipeline runs" hidden></section>',
    script: `window.pipelineRoutes=${JSON.stringify(routes)};const __name=(target,value)=>Object.defineProperty(target,'name',{value,configurable:true});(${pipelineBrowser.toString()})(${JSON.stringify(pageRoutes)},${managementComponents.toString()});`,
  });
}
