import { managementComponents, managementDocument } from '../../../../shared-ui/src/management/index';
import { pipelineBrowser } from './browser';
import { pipelineStageComponents } from './stage-components';
import { readPipelineProof, proofImageReference, proofDeviceId } from './proof';
import type { PipelinePageRoute } from './contracts';
import { appStyle, stageActivityStyle, stageCardStyle, pipelineRegistrationStyle } from './styles';
export type { PipelinePageRoute } from './contracts';

/** Pipeline contents and page routes come from authorized device remote APIs. */
export function pipelineShell(nonce: string, pageRoutes: PipelinePageRoute[]): string {
  return managementDocument(nonce, {
    title: 'Aglit Pipelines', favicon: 'pipelines', breadcrumbs: true,
    headingHtml: '<a id="pipeline-back" href="#" hidden>Pipelines</a><span id="pipeline-breadcrumb-separator" class="breadcrumb-separator" aria-hidden="true" hidden>/</span><span id="pipeline-title" aria-current="page">Pipelines</span> <span id="cd-badge" class="status cd-badge" hidden></span>',
    descriptionHtml: '<span id="pipeline-description" hidden></span>',
    refreshHtml: '<button id="new-pipeline" type="button">New Pipeline</button><button id="refresh" type="button" hidden>Refresh</button>', initialStatus: '', style: appStyle + stageActivityStyle + stageCardStyle + pipelineRegistrationStyle,
    bodyHtml: '<p id="pipeline-device-status" role="status"></p><div id="pipeline-list"></div><section id="pipeline-detail" aria-label="Pipeline runs" hidden></section>',
    script: `const __name=(target,value)=>Object.defineProperty(target,'name',{value,configurable:true});window.aglitPipelineBrowserStart=()=>(${pipelineBrowser.toString()})(${JSON.stringify(pageRoutes)},${managementComponents.toString()},document,{readPipelineProof:(${readPipelineProof.toString()}),proofImageReference:(${proofImageReference.toString()}),proofDeviceId:(${proofDeviceId.toString()})},(${pipelineStageComponents.toString()}));const loader=document.createElement('script');loader.src='/pipeline/remote-client.js';loader.nonce=document.currentScript?.nonce||'';loader.onerror=()=>{document.getElementById('pipeline-device-status').textContent='Employee pipeline access is unavailable. Reload to retry.';document.getElementById('new-pipeline').disabled=true;window.aglitPipelineBrowserStart();};document.head.append(loader);`,
  });
}
