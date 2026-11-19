export type LocalPipelineCommandContext={kind:'local-pipeline';reference:{path:string;sha256:string};repositoryUrl:string;packagePath:string;branch:string;sourceCommit:string};
/** Writes ~/.aglit-ai/pipelines/execution.json from this device's layout when it is missing. */
export function ensureLocalPipelineExecution(input:{repositoryUrl:string;stateDirectory:string}):Promise<boolean>;
export function readLocalPipelineExecution(input:{repositoryUrl:string;packagePath:string;branch:string;sourceCommit:string}):{commandContext:LocalPipelineCommandContext;nativeEnvironment:Record<string,string>}|null;
export function resolveLocalPipelineContext(context:LocalPipelineCommandContext,nativeEnvironment:Record<string,string>):{executable:string;environment:Readonly<Record<string,string>>;context:LocalPipelineCommandContext};

export type RegisteredPipelineRunState={stateRoot:string;stateDirectory:string;pipelineId:string;state:Record<string,unknown>;pipeline:Record<string,unknown>;run:Record<string,unknown>;runFile:string;commandContext:LocalPipelineCommandContext};
export function resolvePipelineRunState(input:{commandContext:LocalPipelineCommandContext;runId:string;configRevision:string;pipelineId?:string}):RegisteredPipelineRunState|null;
export function assertPipelineRunLaunch(resolved:RegisteredPipelineRunState,launch:unknown):void;
