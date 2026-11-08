import type {FolderSyncRecord} from './folder-sync-core.cjs';
export function projectFolderName(name:string):string;
export class AglitProjectDrive {
 constructor(home?:string);
 readonly root:string;readonly privateRoot:string;readonly stateRoot:string;
 initialize(profile:string):Promise<void>;
 isProjectPath(source:string,name:string):boolean;
 isReplicaPath(source:string,employeeId:string,folderId:string):boolean;
 groupAt(owner:string,source:string):Promise<string|null>;
 entries(owner:string):Promise<Array<{name:string;path:string}>>;
 prepare(record:FolderSyncRecord,location:{base:string;source:string;state:string;recovery:string},busy:boolean,ignored:(path:string,excludes:string[])=>boolean):Promise<string>;
}
