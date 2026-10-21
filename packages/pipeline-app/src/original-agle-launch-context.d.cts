export interface OriginalLaunchContextReference {path:string;sha256:string;namesSha256:string;deviceId:string}
export interface OriginalLaunchContextSummary {version:1;deviceId:string;bindingSha256:string;executable:string;workingDirectory:string;environmentNames:string[];namesSha256:string;environmentSha256:string;capturedAt:string;installed:boolean;reviewRequired:true;reference?:OriginalLaunchContextReference}
export function inspectOriginalAgleLaunchContext():{packet:unknown;summary:OriginalLaunchContextSummary};
export function captureOriginalAgleLaunchContext():Promise<OriginalLaunchContextSummary>;
export function readOriginalAgleLaunchContext(reference:OriginalLaunchContextReference,options:{reviewedNamesSha256:string}):{environment:Record<string,string>;executable:string;workingDirectory:string;reference:OriginalLaunchContextReference;environmentSha256:string};

export function readOriginalAgleLaunchContextPolicy():import('./device-pipeline-service.cjs').PipelineCommandContext|null;
export function bindOriginalAgleLaunchContextPolicy(input:{sha256:string;namesSha256:string}):{bound:true;context:import('./device-pipeline-service.cjs').PipelineCommandContext};
