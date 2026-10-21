export type PipelineTargetMetadata={stageId:string;label:string;text:string;url?:string};
export function pipelineTargetMetadata(input:{config:unknown;repositoryUrl?:string;packagePath:string;sourceCommit:string}):PipelineTargetMetadata[];
