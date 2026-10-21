import type {PhysicalHostPipelineOwner} from './device-pipeline-service.cjs';
import type {OriginalWindowsTaskContextSummary} from './original-windows-launch-context.cjs';
export interface OriginalWindowsLaunchReadinessPacket {version:1;kind:'aglit-original-windows-launch-readiness-v1';observedAt:string;deviceId:string;physicalHost:string;vmName:string;owner:PhysicalHostPipelineOwner;configurationSha256:string;taskBindingSha256:string;retirementBindingSha256:string;observedTaskState:string;observedTaskEnabled:boolean;observedFiniteOwners:{pid:number;parent:number;birth:string}[];admissionFenced:false;retirementReady:false;historicalProcessCapture:false;launchContext:OriginalWindowsTaskContextSummary & {reference:import('./original-agle-launch-context.cjs').OriginalLaunchContextReference}}
export type OriginalWindowsLaunchReadiness={available:false;reason:string}|{available:true;receiptPath:string;receiptSha256:string;packet:OriginalWindowsLaunchReadinessPacket};
export function publishOriginalWindowsLaunchReadiness():Promise<OriginalWindowsLaunchReadiness>;
export function readOriginalWindowsLaunchReadiness():OriginalWindowsLaunchReadiness;

export function inspectOriginalWindowsLaunchIdentity():Promise<{owner:PhysicalHostPipelineOwner}>;
