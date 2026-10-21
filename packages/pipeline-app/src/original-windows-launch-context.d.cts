import type {OriginalLaunchContextReference} from './original-agle-launch-context.cjs';
export interface OriginalWindowsTaskContextSummary {kind:'current-original-task-user-environment';historicalProcessCapture:false;executable:string;environmentNames:string[];namesSha256:string;environmentSha256:string;taskBindingSha256:string;reference?:OriginalLaunchContextReference}
export interface OriginalWindowsTaskContextInput {path:string;node:string;taskBindingSha256:string}
export function inspectOriginalWindowsTaskContext(input:OriginalWindowsTaskContextInput):OriginalWindowsTaskContextSummary;
export function captureOriginalWindowsTaskContext(input:OriginalWindowsTaskContextInput):Promise<OriginalWindowsTaskContextSummary & {reference:OriginalLaunchContextReference}>;
export function readOriginalWindowsTaskContext(reference:OriginalLaunchContextReference,options:{reviewedNamesSha256:string}):{executable:string;environment:Record<string,string>;environmentSha256:string;reference:OriginalLaunchContextReference};

export function assertOriginalWindowsLimitedHost():true;
