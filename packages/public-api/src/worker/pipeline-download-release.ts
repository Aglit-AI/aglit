import type {components} from '@aglit-ai/types/generated/public-api-types';
import {strictObject,type PipelineJob} from './pipeline-contract';
import {parseNativeDesktopQualification,type NativeDesktopQualification} from './pipeline-desktop-qualification';

export const downloadResourceIds=['customer-download-mac','customer-download-win'] as const;
export type DownloadResourceId=typeof downloadResourceIds[number];
export type DownloadProducer=components['schemas']['PipelineDownloadProducer'];
export type DownloadReceipt=components['schemas']['PipelineCustomerDownloadReceipt'];
const sha=/^[a-f0-9]{64}$/,commit=/^[a-f0-9]{40}$/,version=/^\d+\.\d+\.\d+$/;
const digest=(v:unknown)=>typeof v==='string'&&sha.test(v);
const positive=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>0;
export function downloadPlatform(resource:unknown):'mac'|'win'|null{
 return resource==='customer-download-mac'?'mac':resource==='customer-download-win'?'win':null;
}
export function isDownloadResource(resource:unknown):resource is DownloadResourceId{return downloadPlatform(resource)!==null;}
export function parseDownloadProducer(value:unknown,checkedAt:number):DownloadProducer{
 strictObject(value,['platform','sourceCommit','inputSha256','versionString','storage','observedAt']);
 if(Object.keys(value).length!==6||!['mac','win'].includes(String(value.platform))||typeof value.sourceCommit!=='string'||!commit.test(value.sourceCommit)||!digest(value.inputSha256)||typeof value.versionString!=='string'||!version.test(value.versionString)||value.storage!=='r2'||value.observedAt!==checkedAt||!positive(value.observedAt))throw Error('Closed native download producer observation required');
 return value as DownloadProducer;
}
export function downloadProducerMatches(producer:DownloadProducer|undefined,resource:unknown,source:unknown,now=Date.now()):producer is DownloadProducer{
 return Boolean(producer&&producer.platform===downloadPlatform(resource)&&producer.sourceCommit===source&&producer.observedAt<=now&&now-producer.observedAt<180000);
}
export function sameDownloadOccurrence(a:NativeDesktopQualification,b:NativeDesktopQualification):boolean{
 return ['platform','jobId','source','configurationDigest','planDigest','pid','birthDigest'].every(key=>a[key as keyof typeof a]===b[key as keyof typeof b]);
}
/** The caller is the existing authenticated, qualified native build socket.
 * Artifact qualification remains a separate native producer admission; caller
 * identifiers, JSON hashes and policy switches never substitute for it. */
export function parseDownloadReceipt(value:unknown,job:PipelineJob,caller:NativeDesktopQualification|undefined,qualified:(proof:NativeDesktopQualification)=>boolean):DownloadReceipt{
 strictObject(value,['version','kind','jobId','resourceId','sourceCommit','sourceTree','package','platform','versionString','storage','inputSha256','installerSha256','inspectionReceiptSha256','qualification','publication','serving','nativeBuild']);
 const p=job.customerDownloadProducer;
 if(p)parseDownloadProducer(p,p.observedAt);
 if(Object.keys(value).length!==17||!isDownloadResource(job.resourceId)||job.action!=='resource-release'||!p||value.version!==1||value.kind!=='aglit-customer-download-publication-v1'||value.jobId!==job.id||value.resourceId!==job.resourceId||value.sourceCommit!==job.sha||typeof value.sourceTree!=='string'||!commit.test(value.sourceTree)||value.package!=='host-app'||value.platform!==downloadPlatform(job.resourceId)||value.platform!==p.platform||p.sourceCommit!==job.sha||value.versionString!==p.versionString||value.inputSha256!==p.inputSha256||value.storage!==p.storage||value.storage!=='r2'||!digest(value.installerSha256)||!digest(value.inspectionReceiptSha256))throw Error('Publication differs from the frozen native customer candidate');
 const native=parseNativeDesktopQualification(value.nativeBuild);
 if(!caller||caller.platform!==value.platform||!sameDownloadOccurrence(native,caller)||!qualified(caller))throw Error('Actual original qualified native publication socket required');
 const q=value.qualification;strictObject(q,['receiptSha256','producerSource','producerPid','producerBirthDigest','inputSha256','installerSha256','checkedAt']);
 if(Object.keys(q).length!==7||!digest(q.receiptSha256)||typeof q.producerSource!=='string'||!commit.test(q.producerSource)||!positive(q.producerPid)||!digest(q.producerBirthDigest)||q.inputSha256!==p.inputSha256||q.installerSha256!==value.installerSha256||!positive(q.checkedAt)||Number(q.checkedAt)>Date.now())throw Error('Trusted final installer acceptance binding required');
 const publication=value.publication,serving=value.serving;
  strictObject(publication,['provider','accountId','bucket','versionPrefix','latestKey','latestSha256','inspectionReceiptSha256','assets','checkedAt','verifier']);
  if(Object.keys(publication).length!==10||publication.provider!=='r2'||publication.accountId!=='8ccd8a0c0c37fbe50594937c55680004'||publication.bucket!=='aglit-package-artifacts'||publication.versionPrefix!==`desktop/customer-releases/${p.platform}/versions/v${p.versionString}/assets`||publication.latestKey!==`desktop/customer-releases/${p.platform}/latest.json`||!digest(publication.latestSha256))throw Error('Exact configured R2 publication required');
  const v=publication.verifier;strictObject(v,['sourceCommit','scriptSha256','receiptSha256','platform','nativePid','nativeBirthDigest','executableSha256','closed']);
  if(Object.keys(v).length!==8||v.sourceCommit!==job.sha||!positive(v.nativePid)||!digest(v.nativeBirthDigest)||!digest(v.executableSha256)||v.closed!==true||!digest(v.scriptSha256)||!digest(v.receiptSha256)||v.receiptSha256!==value.inspectionReceiptSha256||v.platform!==p.platform)throw Error('Independent native R2 verifier binding required');
  strictObject(serving,['provider','versionString','installerSha256','installerBytes','manifestSha256','metadataSha256','checkedAt']);
  if(Object.keys(serving).length!==7||serving.provider!=='r2'||!digest(serving.manifestSha256))throw Error('Actual R2 customer route readback required');

 if(publication.inspectionReceiptSha256!==value.inspectionReceiptSha256||!Array.isArray(publication.assets)||!positive(publication.checkedAt)||Number(publication.checkedAt)<Number(q.checkedAt)||Math.abs(Date.now()-Number(publication.checkedAt))>120000)throw Error('Fresh independently observed publication required');
 for(const asset of publication.assets){strictObject(asset,['name','size','sha256']);if(Object.keys(asset).length!==3||typeof asset.name!=='string'||!/^[A-Za-z0-9._-]{1,200}$/.test(asset.name)||!positive(asset.size)||Number(asset.size)>2147483648||!digest(asset.sha256))throw Error('Closed published native asset required');}
 const name=`Aglit.Customer-${p.versionString}-${p.platform==='mac'?'mac-arm64':'windows-x64'}`;
 const installerName=name+(p.platform==='mac'?'.dmg':'.exe');
 const allowed=p.platform==='mac'?[name+'.dmg',name+'.zip',name+'.zip.blockmap','latest-mac.yml','customer-installer.json','SHA256SUMS']:[name+'.exe','customer-installer-windows.json'];
 if(new Set(publication.assets.map(a=>a.name)).size!==publication.assets.length||!publication.assets.some(a=>a.name===installerName&&a.sha256===value.installerSha256)||(publication.assets.length!==allowed.length||publication.assets.some(a=>!allowed.includes(a.name))))throw Error('Independent publisher asset set differs from the candidate');
 if(serving.versionString!==p.versionString||serving.installerSha256!==value.installerSha256||!positive(serving.installerBytes)||Number(serving.installerBytes)>2147483648||!publication.assets.some(a=>a.name===installerName&&a.sha256===serving.installerSha256&&a.size===serving.installerBytes)||!digest(serving.metadataSha256)||!positive(serving.checkedAt)||Number(serving.checkedAt)<Number(publication.checkedAt)||Math.abs(Date.now()-Number(serving.checkedAt))>120000)throw Error('Actual configured customer serving path readback required');
 return value as DownloadReceipt;
}
