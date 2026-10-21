import type {components} from '@aglit-ai/types/generated/public-api-types';
export type PipelinePackageConfig = components['schemas']['PipelinePackageConfig'];
export type PipelineNode = {
  key:string; branch:string; stageId:string; name:string; needs:string[];
  command?:string; agent?:string; platform?:'darwin'|'win32'|'linux';
  workflow?:boolean; retry:'manual'|'automatic';
};
export function parsePipelineConfig(value:unknown):PipelinePackageConfig;
export function compilePipelineConfig(value:unknown):{config:PipelinePackageConfig;nodes:PipelineNode[]};
