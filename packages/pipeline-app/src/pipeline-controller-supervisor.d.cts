import type {DevicePipelineService,DevicePipelineServiceOptions} from './device-pipeline-service.cjs';
import type {ControllerGenerationManifest,ControllerDrainReceipt} from './pipeline-controller-protocol.cjs';
export type ControllerCandidate={root:string;manifest:ControllerGenerationManifest};
export function createControllerSupervisor(input:{stateRoot:string;selectionFile:string;workerExecPath?:string;retainActiveGeneration?:boolean;nativeMetadata?:{identity(pid:number):Promise<{pid:number;birth:string}>;selection:{exists():boolean;read():Promise<unknown>;write(value:unknown,expected?:Uint8Array):Promise<void>};retention:{retain(worker?:unknown):Promise<void>;close():Promise<void>}};options?:DevicePipelineServiceOptions;holdGenerationFiles?:(candidate:ControllerCandidate)=>Promise<{assertCurrent():void;close():Promise<void>|void}>;onError?:(error:unknown)=>void}):{
 service:DevicePipelineService;
 qualifyParent(qualification:'serving'|'retired'|'unknown'):Promise<void>;
 restore(candidate?:ControllerCandidate):Promise<{stateSha256:string}>;
 prepareInstalledPromotion(updateKey?:string):Promise<{receipt:ControllerDrainReceipt;resume():Promise<void>}>;
 prepareInstalledPromotion(updateKey:string|undefined,attempt:{signal:AbortSignal;report(detail:string,custodyUncertain:boolean):void}|undefined):Promise<{receipt?:ControllerDrainReceipt;resume():Promise<void>}>;
 adopt(candidate:ControllerCandidate):Promise<{stateSha256:string}>;
 hasActiveCustodyFor(candidate:ControllerCandidate):boolean;
 inspect():{ready:boolean;phase:string;sourceCommit?:string;manifestSha256?:string;codeFingerprint?:string;workerPid?:number};
 hasSelection():boolean;
 selectionFile:string;
};
