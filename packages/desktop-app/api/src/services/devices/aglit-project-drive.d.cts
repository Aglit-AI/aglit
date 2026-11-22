import type {FolderSyncRecord} from './project-share-registry.cjs';
export function projectFolderName(name:string):string;
export class AglitProjectDrive {
 constructor(home?:string);
 readonly root:string;readonly privateRoot:string;readonly stateRoot:string;
 initialize(profile:string):Promise<void>;
 isProjectPath(source:string,name:string):boolean;
 isReplicaPath(source:string,employeeId:string,folderId:string):boolean;
 groupAt(owner:string,source:string):Promise<string|null>;
 discoveredName(owner:string,group:string|null,entry:{name:string;path:string}):Promise<string>;
 rebind(record:FolderSyncRecord,location:{base:string;source:string;state:string;recovery:string},target:string,authorize:()=>Promise<void>):Promise<{source:string;recovery?:string}>;
 entries(owner:string):Promise<Array<{name:string;path:string}>>;
 prepare(record:FolderSyncRecord,location:{base:string;source:string;state:string;recovery:string},busy:boolean,ignored:(path:string,excludes:string[])=>boolean):Promise<string>;
}

export function readPrivateDriveRecord(file:string):Promise<unknown>;
export function writePrivateDriveRecord(file:string,value:unknown):Promise<void>;
