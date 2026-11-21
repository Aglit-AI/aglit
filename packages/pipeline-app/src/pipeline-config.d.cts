import type {components} from '@aglit-ai/types/generated/public-api-types';
export type PipelinePackageConfig = components['schemas']['PipelinePackageConfig'];
export type ParsedPipelinePackageConfig = PipelinePackageConfig;
export type PipelineNode = {
  key:string; branch:string; stageId:string; name:string; needs:string[];
  command?:string; shellCommand?:string; packageSource?:string; agent?:string; platform?:'darwin'|'win32'|'linux'; employeeId?:string;
  agentModel?:import('./device-pipeline-service.cjs').PipelineAgentModel;
  /** Minutes before an unreported agent workflow is cancelled and failed. Defaults to 5. */
  agentTimeoutMinutes?:number;
  acceptance?:import('./device-pipeline-service.cjs').PipelineAgentAcceptance;
  workflow?:boolean; retry:'manual'|'automatic'; enabledByDefault?:boolean; manualApproval?:boolean;
};
export function parsePipelineConfig(value:unknown):ParsedPipelinePackageConfig;
export function compilePipelineConfig(value:unknown):{config:ParsedPipelinePackageConfig;nodes:PipelineNode[]};
/** Every pipeline in one pipelines.yaml; id is null for a single-pipeline file. */
export function compilePipelineFile(value:unknown,schedules?:unknown):Array<{id:string|null;name:string;config:ParsedPipelinePackageConfig;nodes:PipelineNode[]}>;
/** Display stages with listed-pipeline step ids qualified (ios/build). */
export function pipelineStages(value:unknown):ParsedPipelinePackageConfig['stages'];
