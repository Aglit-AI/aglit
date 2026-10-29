export interface LegacyTargetBinding {targetId:string;branch:string;gateStages?:Record<string,string>;historicalOnly?:true}
import type {LegacyPipelineSnapshot} from './legacy-pipeline-snapshot.cjs';
import type {OriginalWindowsPipelineSnapshot} from './original-windows-pipeline-snapshot.cjs';
import type {DevicePipeline,DevicePipelineRepository,DevicePipelineRun,PipelineNode} from './device-pipeline-service.cjs';
export interface LegacyRemoteEvidence {
 gates: Array<{reportKey:'package-cd:agle'|'package-cd:eglit';targetId:string;stage:string;value:string|null}>;
 runs?: unknown[];
 logs?: unknown[];
 archiveReferences?: Array<{packagePath:string;[key:string]:unknown}>;
}
export interface LegacyAdoptionPipeline {
 pipelineId:string;
 configRevision:string;
 sourceCommit:string;
 runs:DevicePipelineRun[];
 gates:Record<string,boolean>;
 gateHolds:Array<{nodeKey:string;targetId?:string;reason:string}>;
 gateEvidence: Array<{key:string;targetId:string;stage:string;nodeKey:string;value:{revision:number;enabled:boolean;updatedAt?:string};rawSha256:string}>;
 serialSourceObservations:Array<Record<string,unknown>>;
 sourceQueue:Array<{owner:string;observed:unknown;pending:unknown;notBefore:number}>;
 archiveReferences:unknown[];
 blockers:Array<Record<string,unknown>>;
}
export interface LegacyPipelineAdoptionPlan {
 readonly version:1;
 readonly archivePageTargetId?:string;
 readonly runnerId:'agle'|'eglit';
 readonly sourceDeviceId:'6274c588cc041450'|'ecc0ab8810cb1ebf';
 readonly historyArchiveComplete:false;
 readonly historyArchiveHold:string;
 readonly snapshotSha256:string;
 readonly repositoryId:string;
 readonly remoteEvidenceSha256:string;
 readonly remoteGateEvidence:readonly unknown[];
 readonly verifiedLogs:readonly Readonly<{sha256:string;packet:unknown}>[];
 readonly pipelines:readonly LegacyAdoptionPipeline[];
 readonly blockers:readonly Readonly<Record<string,unknown>>[];
 readonly ready:boolean;
 readonly sha256:string;
}
/** Pure private plan. Acceptance requires digest verification, ready=true,
 * current native custody, unchanged definitions and one durable atomic commit
 * of all history, source pointers, gates/revisions, logs and archive references.
 * The caller must retain the snapshot/remote evidence used to certify it. */
export function buildLegacyPipelineAdoptionPlan(input:{
 archivePageTargetId?:string;
 snapshot:LegacyPipelineSnapshot|OriginalWindowsPipelineSnapshot;
 pipelines:Array<DevicePipeline & {nodes:PipelineNode[];legacyTargets:LegacyTargetBinding[]}>;
 repository:DevicePipelineRepository;
 remoteEvidence:LegacyRemoteEvidence;
}):LegacyPipelineAdoptionPlan;
