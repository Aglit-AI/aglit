import type {PipelineCommandContext} from './device-pipeline-service.cjs';
export function resolveCommandContext(context?:PipelineCommandContext|null,nativeEnvironment?:Record<string,string>):{executable:string;environment:Record<string,string>;context:PipelineCommandContext|null;environmentSha256?:string};
