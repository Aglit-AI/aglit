import type {DevicePipelineService,DevicePipelineServiceOptions} from './device-pipeline-service.cjs';
import type {ControllerGenerationManifest} from './pipeline-controller-protocol.cjs';
export type ControllerCandidate={root:string;manifest:ControllerGenerationManifest};
export function createControllerSupervisor(input:{stateRoot:string;selectionFile:string;options?:DevicePipelineServiceOptions;onError?:(error:unknown)=>void}):{
 service:DevicePipelineService;
 adopt(candidate:ControllerCandidate):Promise<{stateSha256:string}>;
 inspect():{ready:boolean;sourceCommit?:string;manifestSha256?:string};
 selectionFile:string;
};
