import type {parsePipelineExecution} from './package-cd-report.cjs';
type Execution=ReturnType<typeof parsePipelineExecution>;
export type RecordedExecutionSource={path:string;sha256:string}|{kind:'canonical-kv-run';sha256:string};
export interface RecordedExecutionVersions {
 kind:'recorded-execution-versions';
 selectedExecutionSha256:string;
 versions:Array<{executionSha256:string;provenance:RecordedExecutionSource}>;
}
export type RecordedExecutionProvenance=RecordedExecutionSource|RecordedExecutionVersions;
export function selectRecordedExecution(left:unknown,right:unknown):Execution|null;
export function mergeRecordedExecutions(left:{execution:unknown;provenance:RecordedExecutionProvenance},right:{execution:unknown;provenance:RecordedExecutionProvenance}):{execution:Execution;provenance:RecordedExecutionVersions}|null;
