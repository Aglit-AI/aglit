import type {LegacyRemoteEvidence} from './legacy-pipeline-adoption.cjs';
import type {LegacyPipelineSnapshot} from './legacy-pipeline-snapshot.cjs';
export function createLegacyPipelineRemoteEvidenceReader(): {
 read(input:{configuration:unknown;includeHistory:boolean;snapshot?:LegacyPipelineSnapshot;historyPage?:{targetId:string;cursor?:string;/** Canonical KV page size, 10 through 100. */limit?:number}}):Promise<LegacyRemoteEvidence>;
 readLog(selector:{pipelineId:string;targetId:string;runId:string;attemptId:string},configuration:unknown):Promise<unknown|null>;
};
