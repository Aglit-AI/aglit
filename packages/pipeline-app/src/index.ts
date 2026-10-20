import { GENERATED_PUBLIC_API_ROUTE_SPECS } from '@aglit-ai/public-api-client/generated-routes';
import { managementComponents, managementDocument } from '@aglit-ai/shared-ui/management';
import { pipelineBrowser } from './browser';
import type { PipelineCleanupCompleted, PipelineIndependentNativeBuild, PipelinePageRoute } from './contracts';
import { appStyle, stageActivityStyle } from './styles';

/** Backend policy helpers stay authoritative and are injected by the authenticated API. */
export function pipelineShell(nonce: string, cleanupCompleted: PipelineCleanupCompleted,
  independentNativeBuild: PipelineIndependentNativeBuild, pageRoutes: PipelinePageRoute[]): string {
  const specs = GENERATED_PUBLIC_API_ROUTE_SPECS;
  const external = (key: keyof typeof specs) => (specs[key].target === 'api' ? '/api' : '') + specs[key].pathTemplate;
  const routes = { packageCd: external('/pipeline/package-cd'), packageCdGate: external('/pipeline/package-cd/gates'), snapshot: external('/pipeline'), commits: external('/pipeline/commits'),
    command: external('/pipeline/commands'), control: external('/pipeline/controls'), storeReviewNote: external('/pipeline/store-review-note'), serviceStatus:external('/pipeline/service-status'), serviceControl:external('/pipeline/service-controls') };
  return managementDocument(nonce, {
    title: 'Aglit Pipelines', favicon: 'pipelines', eyebrow: 'Aglit / Release operations',
    headingHtml: '<span id="pipeline-title">Pipelines</span> <span id="cd-badge" class="status cd-badge" hidden></span>',
    descriptionHtml: '<a id="pipeline-back" class="header-back" href="https://pipelines.aglit.ai/" hidden>← All pipelines</a><span>Manage cleanup, checks and release workflows.</span>',
    refreshHtml: '<div id="refresh"></div>', initialStatus: 'Connecting…', style: appStyle + stageActivityStyle,
    bodyHtml: '<section id="package-cd" aria-label="Current package releases"></section><section id="pipeline-service" aria-label="Pipeline service"></section><div id="source" class="source" hidden></div><div id="flows"></div><details id="history" hidden></details>',
    script: `window.pipelineRoutes=${JSON.stringify(routes)};const __name=(target,value)=>Object.defineProperty(target,'name',{value,configurable:true});(${pipelineBrowser.toString()})(${cleanupCompleted.toString()},${independentNativeBuild.toString()},${JSON.stringify(pageRoutes)},${managementComponents.toString()});`,
  });
}
