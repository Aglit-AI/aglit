import type {components} from '@aglit-ai/types/generated/public-api-types';
import {strictObject} from './pipeline-contract';

/** Runner-authenticated metadata only; no provider accounts, paths or credentials. */
export function parseModelProxyStatus(value:unknown):components['schemas']['PipelineModelProxyStatus'] {
  const keys=['checkedAt','physicalHost','state','publicHealthy','serviceHealthy','releaseId','version','sourceCommit','originPort','trustedWorkerFingerprint','reason'];
  strictObject(value,keys);
  if(Object.keys(value).length!==keys.length||!Number.isSafeInteger(value.checkedAt)||Math.abs(Date.now()-Number(value.checkedAt))>120000||value.physicalHost!=='mike.tailnet.ts.net'||
    !['healthy','unhealthy','unknown'].includes(String(value.state))||typeof value.publicHealthy!=='boolean'||value.serviceHealthy!==null&&typeof value.serviceHealthy!=='boolean'||
    value.releaseId!==null&&(typeof value.releaseId!=='string'||!/^[A-Za-z0-9._-]{1,128}$/.test(value.releaseId))||
    value.version!==null&&(typeof value.version!=='string'||!/^\d+\.\d+\.\d+$/.test(value.version))||
    value.sourceCommit!==null&&(typeof value.sourceCommit!=='string'||!/^[a-f0-9]{40}$/.test(value.sourceCommit))||
    value.originPort!==null&&(!Number.isSafeInteger(value.originPort)||Number(value.originPort)<1024||Number(value.originPort)>65535)||
    value.trustedWorkerFingerprint!==null&&(typeof value.trustedWorkerFingerprint!=='string'||!/^[a-f0-9]{64}$/.test(value.trustedWorkerFingerprint))||
    !['none','public-unhealthy','service-unhealthy','mike-unavailable','routing-unverified','identity-mismatch'].includes(String(value.reason)))throw Error('Invalid model proxy observation');
  if(value.state==='healthy'&&(!value.publicHealthy||value.serviceHealthy!==true||value.originPort===null||value.releaseId===null||value.version===null||value.trustedWorkerFingerprint===null||value.reason!=='none')||value.state!=='healthy'&&value.reason==='none')throw Error('Unverified model proxy health');
  return value as components['schemas']['PipelineModelProxyStatus'];
}
