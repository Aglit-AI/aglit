import type {LegacyPipelineSnapshot} from './legacy-pipeline-snapshot.cjs';
import type {OriginalWindowsPipelineSnapshot} from './original-windows-pipeline-snapshot.cjs';
import type {DevicePipelineService} from './device-pipeline-service.cjs';
export function readLegacyPipelineEvidence(input:{
 directory:string;planSha256:string;snapshotSha256:string;readRecord(file:string):unknown;
}):{
 snapshot:LegacyPipelineSnapshot|OriginalWindowsPipelineSnapshot;
 definitions:Awaited<ReturnType<DevicePipelineService['getLegacyAdoptionDefinitions']>>;
 manifest:Record<string,unknown>;
};
