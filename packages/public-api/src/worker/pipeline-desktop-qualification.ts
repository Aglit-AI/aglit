import { pipelineDeviceBinding } from './pipeline-device-bindings';
import type {components} from '@aglit-ai/types/generated/public-api-types';
import {strictObject} from './pipeline-contract';
import type {PipelineJob} from './pipeline-contract';
export type NativeDesktopQualification=components['schemas']['PipelineNativeDesktopQualification'];
export type WindowsDesktopProfile=components['schemas']['PipelineWindowsDesktopProfile'];
const windowsBinding = pipelineDeviceBinding('desktop-win');
const macBinding = pipelineDeviceBinding('desktop-mac');
export const windowsDesktopDevice=windowsBinding.deviceId;
export const windowsDesktopHost=windowsBinding.physicalHost;
export const macDesktopDevice=macBinding.deviceId;
export const macDesktopHost=macBinding.physicalHost;
/** Routing only: an authenticated worker may narrow eligible native targets.
 * Never infer authority from platform/device identifiers. */
export function nativeCommandScopeMatches(deviceIds:readonly string[],platform:unknown,targets:readonly {deviceId:string;platform:string}[]):boolean{
 if(platform===undefined)return true;
 if(!['mac','win'].includes(String(platform))||!deviceIds.length)return false;
 return deviceIds.every(id=>{const matches=targets.filter(t=>t.deviceId===id);return matches.length===1&&matches[0].platform===platform;});
}
const digest=/^[a-f0-9]{64}$/,uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export function parseWindowsDesktopProfile(value:unknown):WindowsDesktopProfile{
 strictObject(value,['configurationDigest','publisherKeyId','physicalHardwareId','runtimeSid']);
 if(Object.keys(value).length!==4||!['configurationDigest','publisherKeyId'].every(k=>typeof value[k]==='string'&&digest.test(value[k] as string))||typeof value.physicalHardwareId!=='string'||!uuid.test(value.physicalHardwareId)||typeof value.runtimeSid!=='string'||!/^S-1-5-21-(\d+-){3}\d+$/.test(value.runtimeSid))throw Error('Closed native Windows publisher profile required');
 return value as WindowsDesktopProfile;
}
export function sameWindowsDesktopProfile(a:WindowsDesktopProfile,b:WindowsDesktopProfile):boolean{
 return (['configurationDigest','publisherKeyId','physicalHardwareId','runtimeSid'] as const).every(key=>a[key]===b[key]);
}
/** Original versioned ownership only; an OS selector is never an owner. */
export function originalNativeListenerPlatform(job:PipelineJob):'mac'|'win'|null{
 const u=job.listenerUpdate;
 if(job.action!=='resource-release'||job.resourceId!=='public-worker'||job.flowId!=='public-api'||job.channel!=='production'||!job.listenerUpdateOnly||job.listenerHandoffInspection||
   !uuid.test(job.id)||!u||!['waiting-idle','staging-build','handoff-build','build-ready','staging','handoff','verified'].includes(u.state)||
   typeof job.sha!=='string'||!/^[a-f0-9]{40}$/.test(job.sha)||u.source!==job.sha)return null;
 if(job.listenerPlatform===undefined&&u.version===2&&u.deviceId===macDesktopDevice&&u.physicalHost===macDesktopHost)return 'mac';
 if(job.listenerPlatform!=='win'||u.version!==3||u.deviceId!==windowsDesktopDevice||u.physicalHost!==windowsDesktopHost||!u.profile)return null;
 try{parseWindowsDesktopProfile(u.profile);return 'win';}catch{return null;}
}
export function validNativeListenerPredecessor(version:number|undefined,kind:unknown,pid:unknown,initial:unknown):boolean{
 if(initial!==undefined)return initial===true&&version===3&&kind==='commands'&&pid===null;
 return Number.isSafeInteger(pid)&&Number(pid)>0;
}
export function recordNativeListenerPredecessor(update:NonNullable<PipelineJob['listenerUpdate']>,kind:'build'|'commands',pid:unknown,initial:unknown):void{
 if(!validNativeListenerPredecessor(update.version,kind,pid,initial))throw Error('Original native listener predecessor required');
 if(kind==='build')update.buildOldPid=Number(pid);
 else update.oldPid=pid===null?null:Number(pid);
}
export function parseNativeDesktopQualification(value:unknown,now=Date.now()):NativeDesktopQualification{
 const common=['version','platform','producer','jobId','source','configurationDigest','planDigest','pid','birthDigest','checkedAt'];
 strictObject(value,[...common,...(value&&typeof value==='object'&&'platform' in value&&value.platform==='win'?['deviceId','physicalHost','physicalHardwareId','runtimeSid','publisherKeyId']:[])]);
 const windows=value.platform==='win';
 if(Object.keys(value).length!==common.length+(windows?5:0)||value.version!==(windows?2:1)||(!windows&&value.platform!=='mac')||value.producer!=='managed-shell-v1'||typeof value.jobId!=='string'||!uuid.test(value.jobId)||typeof value.source!=='string'||!/^[a-f0-9]{40}$/.test(value.source)||!['configurationDigest','planDigest','birthDigest'].every(k=>typeof value[k]==='string'&&digest.test(value[k] as string))||!Number.isSafeInteger(value.pid)||Number(value.pid)<1||!Number.isSafeInteger(value.checkedAt))throw Error('Fresh native desktop qualification required');
 if(Number(value.checkedAt)>now)throw Error('Native qualification timestamp future');
 if(now-Number(value.checkedAt)>=150000)throw Error('Native qualification timestamp expired');
 if(windows){
  if(value.deviceId!==windowsDesktopDevice||value.physicalHost!==windowsDesktopHost)throw Error('Original Windows physical host required');
  parseWindowsDesktopProfile({configurationDigest:value.configurationDigest,publisherKeyId:value.publisherKeyId,physicalHardwareId:value.physicalHardwareId,runtimeSid:value.runtimeSid});
 }
 return value as NativeDesktopQualification;
}
export function matchingNativeDesktopPair(a:NativeDesktopQualification,b:NativeDesktopQualification):boolean{
 if(a.platform!==b.platform||a.jobId!==b.jobId||a.source!==b.source||a.configurationDigest!==b.configurationDigest)return false;
 return a.platform==='mac'||b.platform==='win'&&sameWindowsDesktopProfile(a,b);
}
/** Authority is the authenticated original admission receipt and per-kind ticket,
 * never a source summary, reachable host, claimed role or proof identifier. */
export function nativeDesktopAdmissionMatches(job:PipelineJob|undefined,stage:{plan_digest:string;ticket:string}|undefined,proof:NativeDesktopQualification,channel:string,ticket?:string):boolean{
 if(!['builds','commands'].includes(channel))return false;
 const u=job?.listenerUpdate,build=channel==='builds';
 if(!job?.listenerUpdateOnly||u?.state!=='verified'||job.sha!==proof.source||u.source!==proof.source||!stage||stage.plan_digest!==proof.planDigest||ticket!==undefined&&stage.ticket!==ticket||proof.pid!==(build?u.buildNewPid:u.newPid)||proof.birthDigest!==(build?u.buildBirthDigest:u.newBirthDigest))return false;
 if(proof.platform==='win')return job.listenerPlatform==='win'&&u.version===3&&u.deviceId===windowsDesktopDevice&&u.physicalHost===windowsDesktopHost&&Boolean(u.profile&&sameWindowsDesktopProfile(u.profile,proof));
 return job.listenerPlatform===undefined&&u.version===2&&u.deviceId===macDesktopDevice&&u.physicalHost===macDesktopHost;
}
