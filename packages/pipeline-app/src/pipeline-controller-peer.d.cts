import type {ChildProcess} from 'node:child_process';
export function createControllerPeer(options:{endpoint:ChildProcess|NodeJS.Process;channel:string;dispatch(method:string,args:unknown[]):Promise<unknown>;timeoutMs?:number}):{call(method:string,args?:unknown[]):Promise<unknown>;close():void;inspect():{pending:number;active:number;connected:boolean}};
