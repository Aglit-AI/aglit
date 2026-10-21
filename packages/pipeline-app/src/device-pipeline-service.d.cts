export type PipelineExecutionStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'interrupted' | 'skipped';
export type PipelineTaskReference = {taskId:string;runId:string;sessionId?:string;status?:string;nativeStatus?:string;agentId?:string;workspaceId?:string;deviceId?:string};
export type PipelineNode = {key:string;branch:string;stageId:string;command?:string;agent?:string;name:string;needs:string[];platform?:'darwin'|'win32'|'linux';workflow?:boolean;retry?:'automatic'|'manual'};
export type DevicePipelineRepository = {id:string;repositoryUrl:string;branch:string;name:string;createdAt:string;updatedAt:string;sourceCommit?:string;pipelineIds:string[];configurationErrors:{configPath:string;message:string}[];lastError?:string;admissionHold?:string};
export type PipelineConfiguration = {version:1;name:string;description?:string;cache:{directory:string};inputs?:string[];stages:unknown[]};
export type DevicePipeline = {id:string;repositoryId:string;repositoryUrl:string;branch:string;name:string;packageName:string;packagePath:string;configPath:string;sourceCommit:string;configRevision:string;config:PipelineConfiguration;status:string;updatedAt:string;activeRunId?:string;lastRunId?:string;currentRun?:DevicePipelineRun;currentRunUnavailable?:boolean;pendingSourceCommit?:string;gates:Record<string,boolean>;configurationError?:string;lastError?:string;waitReason?:string};
export type PipelineCommandAttempt = {id:string;status:PipelineExecutionStatus;kind:'command'|'agent'|'remote';startedAt:string;completedAt?:string;closureConfirmed?:boolean;exitCode?:number;task?:PipelineTaskReference;error?:string;observationError?:string};
export type PipelineSourceReuse = {retainedWorktree:boolean;generatedInputReuse?:{sharedFiles:number;sharedLogicalBytes:number;skippedFiles:number;previousCaptureSharedFiles:number;previousCaptureSharedLogicalBytes:number;nativeCloningAvailable:boolean;previousCapture:null|{sourceCommit:string;recordSha256:string;admitted:boolean}}};
export type DevicePipelineRun = {id:string;pipelineId:string;repositoryId:string;sourceCommit:string;configRevision:string;config:PipelineConfiguration;nodes:PipelineNode[];packagePath:string;status:string;createdAt:string;startedAt?:string;completedAt?:string;imported?:boolean;previousRunId?:string;cacheReuse?:{source:PipelineSourceReuse;branches:Record<string,PipelineSourceReuse>};commands:{id:string;key:string;status:PipelineExecutionStatus;waitReason?:string;reason?:string;retryAt?:string;attempts:PipelineCommandAttempt[]}[]};
export type PipelineNodeContext = {pipelineId:string;runId:string;commandId:string;sourceCommit:string;configRevision:string;node:PipelineNode;cwd:string;cacheDirectory:string;buildDirectory:string};
export type DevicePipelineServiceOptions = {
  stateRoot?:string;
  onError?:(error:unknown)=>void;
  nodeEnvironment?:(input:{pipeline:DevicePipeline;run:DevicePipelineRun;node:PipelineNode})=>Promise<Partial<Record<'AGLIT_PACKAGE_CD_SOURCE_COMMIT'|'AGLIT_PACKAGE_CD_STATE_DIRECTORY'|'AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT',string>>>|Partial<Record<'AGLIT_PACKAGE_CD_SOURCE_COMMIT'|'AGLIT_PACKAGE_CD_STATE_DIRECTORY'|'AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT',string>>;
  decodeYaml?:(text:string)=>unknown;
  admissionPolicy?:(pipeline:DevicePipeline,sourceCommit:string)=>Promise<{allowed:boolean;reason?:string}>|{allowed:boolean;reason?:string};
  agentAdapter?:{start(input:PipelineNodeContext & {instruction:string;admissionKey:string}):Promise<PipelineTaskReference>;poll(reference:PipelineTaskReference):Promise<{status:string;closureConfirmed?:boolean;task?:PipelineTaskReference;completedAt?:string;log?:string;error?:string}>};
  executionAdapter?:{start(input:PipelineNodeContext & {repository:DevicePipelineRepository;admissionKey:string}):Promise<unknown>;poll(reference:unknown):Promise<{status:string;closureConfirmed?:boolean;completedAt?:string;exitCode?:number;task?:PipelineTaskReference}>};
};
export interface DevicePipelineService {
  registerRepository(input:{repositoryUrl:string;branch?:string;name?:string;displayName?:string}):Promise<DevicePipelineRepository>;
  listRepositories():Promise<{repositories:DevicePipelineRepository[]}>;
  listPipelines():Promise<{pipelines:DevicePipeline[]}>;
  getPipeline(id:string):Promise<DevicePipeline>;
  listRuns(id:string,options?:{limit?:number;before?:string}):Promise<{runs:DevicePipelineRun[];hasMore:boolean;nextCursor?:string}>;
  getRun(id:string,runId:string):Promise<DevicePipelineRun>;
  getCommandLog(id:string,runId:string,commandId:string,attemptId?:string):Promise<{available:boolean;text:string;chunks:{sequence:number;stream:string;text:string}[];complete:boolean;status:string;offset:number;totalBytes:number;attemptId?:string;truncated?:boolean;task?:PipelineTaskReference}>;
  requestRun(id:string,input?:{requestedBy?:string;sourceCommit?:string}):Promise<DevicePipeline>;
  setGate(id:string,stageId:string,enabled:boolean):Promise<DevicePipeline>;
  tick():Promise<{checkedAt:string;pipelines:number}>;
  start():void;
  close():Promise<void>;
  adoptRepository(input:{directory:string;repositoryUrl:string;branch:string;name?:string;holdReason?:string}):Promise<DevicePipelineRepository>;
  setAdmissionHold(id:string,reason:string|null):Promise<DevicePipelineRepository>;
  seedHistory(input:{pipelineId:string;runs:DevicePipelineRun[];completedSourceCommit?:string;gates?:Record<string,boolean>}):Promise<DevicePipeline>;
}
export function createDevicePipelineService(options?:DevicePipelineServiceOptions):DevicePipelineService;
export function validateRepositoryUrl(value:string):string;
export function repositoryIdentity(value:string):string;
