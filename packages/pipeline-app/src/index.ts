import { GENERATED_PUBLIC_API_ROUTE_SPECS } from '@aglit-ai/public-api-client/generated-routes';
import { managementComponents, managementDocument } from '@aglit-ai/shared-ui/management';
import { packageCdReportSources } from './package-cd-report.cjs';
import { pipelineBrowser } from './browser';
import type { PipelinePageRoute } from './contracts';
import { appStyle, stageActivityStyle } from './styles';
export type { PipelinePageRoute } from './contracts';

/** The authenticated API supplies the closed package page catalog. */
export function pipelineShell(nonce: string, pageRoutes: PipelinePageRoute[]): string {
  const specs = GENERATED_PUBLIC_API_ROUTE_SPECS;
  const external = (key: keyof typeof specs) => (specs[key].target === 'api' ? '/api' : '') + specs[key].pathTemplate;
  const routes = { workflowHistory: external('/pipeline/workflow-history'), packageCd: external('/pipeline/package-cd'), packageCdGate: external('/pipeline/package-cd/gates'), packageCdRecovery: external('/pipeline/package-cd/recovery'), packageCdBuild: external('/pipeline/package-cd/build-current'), storeReviewNote: external('/pipeline/store-review-note') };
  return managementDocument(nonce, {
    title: 'Aglit Pipelines', favicon: 'pipelines', breadcrumbs: true,
    headingHtml: '<a id="pipeline-back" href="https://pipelines.aglit.ai/" hidden>All Pipelines</a><span id="pipeline-breadcrumb-separator" class="breadcrumb-separator" aria-hidden="true" hidden>/</span><span id="pipeline-title" aria-current="page">All Pipelines</span> <span id="cd-badge" class="status cd-badge" hidden></span>',
    descriptionHtml: '<span id="pipeline-description" hidden></span>',
    refreshHtml: '<button id="refresh" type="button" hidden>Refresh</button>', initialStatus: '', style: appStyle + stageActivityStyle,
    bodyHtml: '<div id="pipeline-list"></div><section id="pipeline-detail" aria-label="Release workflow" hidden></section>',
    script: `window.pipelineRoutes=${JSON.stringify(routes)};const __name=(target,value)=>Object.defineProperty(target,'name',{value,configurable:true});(${pipelineBrowser.toString()})(${JSON.stringify(pageRoutes)},${managementComponents.toString()},${JSON.stringify(packageCdReportSources)});`,
  });
}
