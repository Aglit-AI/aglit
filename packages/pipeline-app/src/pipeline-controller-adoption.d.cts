import type {createControllerSupervisor,ControllerCandidate} from './pipeline-controller-supervisor.cjs';
import type {createControllerSourcePreparer} from './pipeline-controller-source.cjs';
export type InstalledControllerCandidate={id:string;version:string;sourceCommit:string};
export type ControllerParentQualification='serving'|'retired'|'unknown';
export type InstalledControllerUpdater={
 qualify():Promise<ControllerParentQualification>;
 current():{version:string;sourceCommit?:string};
 stage():Promise<InstalledControllerCandidate|null>;
 promote(candidate:InstalledControllerCandidate):Promise<{verified:true;version:string;sourceCommit:string}>;
};
export function createAutomaticControllerAdoption(input:{
 supervisor:ReturnType<typeof createControllerSupervisor>;
 initialCandidate?:()=>Promise<ControllerCandidate>;
 sourcePreparer?:ReturnType<typeof createControllerSourcePreparer>;
 installedRuntime?:InstalledControllerUpdater;
 onError?:(error:unknown)=>void;
 intervalMs?:number;
}):{start():void;tick():Promise<void>;close():Promise<void>;inspect():{ready:boolean;phase:string;sourceCommit?:string;error?:string;installedPhase?:string;installedVersion?:string}};
