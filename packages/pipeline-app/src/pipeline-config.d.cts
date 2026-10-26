import type {components} from '@aglit-ai/types/generated/public-api-types';
export type PipelinePackageConfig = components['schemas']['PipelinePackageConfig'];
export type ParsedPipelinePackageConfig = PipelinePackageConfig & {selfUpdate:boolean};
export type PipelineNode = {
  key:string; branch:string; stageId:string; name:string; needs:string[];
  command?:string; agent?:string; platform?:'darwin'|'win32'|'linux';
  workflow?:boolean; retry:'manual'|'automatic'; enabledByDefault?:boolean;
};
export function parsePipelineConfig(value:unknown):ParsedPipelinePackageConfig;
export function compilePipelineConfig(value:unknown):{config:ParsedPipelinePackageConfig;nodes:PipelineNode[]};
