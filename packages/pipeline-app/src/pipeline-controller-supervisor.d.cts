import type {DevicePipelineService,DevicePipelineServiceOptions} from './device-pipeline-service.cjs';
import type {ControllerGenerationManifest,ControllerDrainReceipt} from './pipeline-controller-protocol.cjs';
export type ControllerCandidate={root:string;manifest:ControllerGenerationManifest};
export function createControllerSupervisor(input:{stateRoot:string;selectionFile:string;workerExecPath?:string;options?:DevicePipelineServiceOptions;holdGenerationFiles?:(candidate:ControllerCandidate)=>Promise<{assertCurrent():void;close():Promise<void>|void}>;onError?:(error:unknown)=>void}):{
 service:DevicePipelineService;
 qualifyParent(qualification:'serving'|'retired'|'unknown'):Promise<void>;
 restore(candidate?:ControllerCandidate):Promise<{stateSha256:string}>;
 prepareInstalledPromotion():Promise<{receipt:ControllerDrainReceipt;resume():Promise<void>}>;
 adopt(candidate:ControllerCandidate):Promise<{stateSha256:string}>;
 inspect():{ready:boolean;phase:string;sourceCommit?:string;manifestSha256?:string};
 hasSelection():boolean;
 selectionFile:string;
};
