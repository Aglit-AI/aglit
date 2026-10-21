import { GENERATED_PUBLIC_API_ROUTE_SPECS } from '@aglit-ai/public-api-client/generated-routes';
import { managementComponents, managementDocument } from '@aglit-ai/shared-ui/management';
import { pipelineBrowser } from './browser';
import type { PipelinePageRoute } from './contracts';
import { appStyle, stageActivityStyle, pipelineRegistrationStyle } from './styles';
export type { PipelinePageRoute } from './contracts';

/** The authenticated API supplies the closed package page catalog. */
export function pipelineShell(nonce: string, pageRoutes: PipelinePageRoute[]): string {
  const specs = GENERATED_PUBLIC_API_ROUTE_SPECS;
  const external = (key: keyof typeof specs) => (specs[key].target === 'api' ? '/api' : '') + specs[key].pathTemplate;
  const routes = { pipelines: external('/pipeline/pipelines'), runs: external('/pipeline/runs'), run: external('/pipeline/runs/:runId'), logs: external('/pipeline/runs/:runId/steps/:attemptId/logs'), archived: external('/pipeline/archived-history'), packageCdGate: external('/pipeline/package-cd/gates'), packageCdRecovery: external('/pipeline/package-cd/recovery'), packageCdBuild: external('/pipeline/package-cd/build-current') };
  return managementDocument(nonce, {
    title: 'Aglit Pipelines', favicon: 'pipelines', breadcrumbs: true,
    headingHtml: '<a id="pipeline-back" href="https://pipelines.aglit.ai/" hidden>Pipelines</a><span id="pipeline-breadcrumb-separator" class="breadcrumb-separator" aria-hidden="true" hidden>/</span><span id="pipeline-title" aria-current="page">Pipelines</span> <span id="cd-badge" class="status cd-badge" hidden></span>',
    descriptionHtml: '<span id="pipeline-description" hidden></span>',
    refreshHtml: '<button id="new-pipeline" type="button">New Pipeline</button><button id="refresh" type="button" hidden>Refresh</button>', initialStatus: '', style: appStyle + stageActivityStyle + pipelineRegistrationStyle,
    bodyHtml: '<p id="pipeline-device-status" role="status"></p><div id="pipeline-list"></div><section id="pipeline-detail" aria-label="Pipeline runs" hidden></section>',
    script: `window.pipelineRoutes=${JSON.stringify(routes)};const __name=(target,value)=>Object.defineProperty(target,'name',{value,configurable:true});window.aglitPipelineBrowserStart=()=>(${pipelineBrowser.toString()})(${JSON.stringify(pageRoutes)},${managementComponents.toString()});const loader=document.createElement('script');loader.src='/pipeline/remote-client.js';loader.nonce=document.currentScript?.nonce||'';loader.onerror=()=>{document.getElementById('pipeline-device-status').textContent='Employee pipeline access is unavailable. Reload to retry.';document.getElementById('new-pipeline').disabled=true;window.aglitPipelineBrowserStart();};document.head.append(loader);`,
  });
}
