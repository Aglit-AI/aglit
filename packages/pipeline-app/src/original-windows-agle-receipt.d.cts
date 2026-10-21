import type {PhysicalHostPipelineOwner} from './device-pipeline-service.cjs';
import type {OriginalWindowsPipelineSnapshot} from './original-windows-pipeline-snapshot.cjs';
export type OriginalWindowsHandoffOnAgle={owner:PhysicalHostPipelineOwner;certificateSha256:string;installedReceiptSha256:string;certificate:Record<string,unknown> & {configurationSha256:string;nativeSnapshotSha256:string};nativeSnapshot:OriginalWindowsPipelineSnapshot;configuration:Record<string,unknown>;configurationText:string};
export function readOriginalWindowsHandoffOnAgle():OriginalWindowsHandoffOnAgle;
/** Explicit one-time operator action. Executes fixed original physical SSH peer; never callable from HTTP. */
export function transferOriginalWindowsHandoffToAgle(input:{exporterFile:string;exporterSha256:string}):Promise<OriginalWindowsHandoffOnAgle>;
