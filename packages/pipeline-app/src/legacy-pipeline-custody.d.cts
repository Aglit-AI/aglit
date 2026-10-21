import type {DevicePipelineService,LegacyAdoptionReceipt} from './device-pipeline-service.cjs';
import type {LegacyRemoteEvidence} from './legacy-pipeline-adoption.cjs';
import type {LegacyPipelineSnapshot} from './legacy-pipeline-snapshot.cjs';
export type LegacyPipelineIdentity={deviceId:string;configPath?:string;readRemoteEvidence?:(input:{configuration:unknown;includeHistory:boolean;snapshot?:LegacyPipelineSnapshot})=>Promise<LegacyRemoteEvidence>};
export type LegacyOwnerProof={scope:string;sha256:string;observedAt:string};
export function isOriginalRepository(url:unknown):boolean;
export function createLegacyPipelineCustody(identity:LegacyPipelineIdentity):{
 policy(pipeline:{id:string;repositoryId:string;repositoryUrl?:string}):Promise<{allowed:boolean;reason?:string}>;
 nativeEnvironment(input:{id:string;repositoryId:string;repositoryUrl?:string;packagePath:string;sourceCommit:string;node:{platform?:string;branch:string}}):Promise<Record<string,string>>;
 prepareAdoption(input?:{supervisedOwners?:{pid:number;birth:string;launchPath:string}[]}):{snapshot:LegacyPipelineSnapshot;configuration:unknown;ownerProof:LegacyOwnerProof[]};
 commitAdoption(service:DevicePipelineService,input:{repositoryId:string;preserveAdmissionHold?:boolean;legacyTargetsByPipeline:Record<string,{targetId:string;branch:string;gateStages?:Record<string,string>}[]>;remoteEvidence?:LegacyRemoteEvidence}):Promise<LegacyAdoptionReceipt & {ownerProof:LegacyOwnerProof[]}>;
 restoreAdoption(service:DevicePipelineService,input:{repositoryId:string}):Promise<LegacyAdoptionReceipt & {ownerProof:LegacyOwnerProof[]}>;
 close():void;
 inspect():{deviceId:string;physicalHost:string;config:unknown;handoffHeld:boolean;certified:boolean};
};

/** Installed-key-bound original Agle source only; never a registered user repo. */
export function originalControllerSourceDirectory():string;
/** True only for the closed public installer implementation. */
export const requiresPrivateSourceParent:boolean;
