import type {DevicePipelineServiceOptions} from './device-pipeline-service.cjs';
import type {ControllerGenerationManifest} from './pipeline-controller-protocol.cjs';
export function createControllerParentBridge(options:DevicePipelineServiceOptions):{options:DevicePipelineServiceOptions;registerGeneration(verified:{root:string;manifest:ControllerGenerationManifest}):void;inspect():{operations:number;heldExternalHandles:number;unrestored:string[]}};
