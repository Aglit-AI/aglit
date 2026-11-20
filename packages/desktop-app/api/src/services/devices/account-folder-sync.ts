import { watch, type FSWatcher } from 'node:fs';
import { projectFolderName, type AglitProjectDrive } from './aglit-project-drive.cjs';
import { realpath } from 'node:fs/promises';
import { basename } from 'node:path';
import { createHash, createPublicKey, randomUUID } from 'node:crypto';
import { configurationBatches, managementRecords } from './folder-sync-management.cjs';
import type { RuntimeApi } from '@aglit-ai/types';
import type { PublicApiSchemaResponseBody } from '@aglit-ai/types/generated/public-api-types';
import { requestPrivateDevice } from '../provider/remote-model-connection-client';
import { privateAccountDeviceChannel } from '../remote/private-account-device-channel';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { getPublicApiBaseUrl } from '../../config/remote-config';
import { createBearerAuthHeaders } from '../../utils/public-api-client';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner, userModelConnections } from '../provider/user-model-connections';
import { readRemoteDeviceIdentity } from '../remote/remote-device-identity';
import type { FolderSyncCore, FolderSyncScope, FolderSyncRecord } from './folder-sync-core.cjs';

type Registry = PublicApiSchemaResponseBody<'/api/users/me/folder-sync/groups','get'>;
type Group = Registry['groups'][number];
type Folder = RuntimeApi.FolderSyncFolder;
type FolderChangeIntent = {folderId:string;registration:boolean};
const config=(f:Folder):Folder=>({id:f.id,name:f.name,role:f.role,enabled:f.enabled,excludes:f.excludes,
  ...(f.team_id?{team_id:f.team_id}:{}),...(f.path?{path:f.path}:{}),...(f.source?{source:f.source}:{}),...(f.account_group_id?{account_group_id:f.account_group_id}:{})});
const keyFingerprint=(key:string)=>createHash('sha256').update(createPublicKey(key).export({type:'spki',format:'der'})).digest('hex');

const portableProjectKey=(name:string)=>projectFolderName(name).normalize('NFC').toLowerCase();
function unusedDriveGroupId(ownerId:string,name:string,groups:readonly Group[]):string {
  const occupied=new Set(groups.map(group=>group.id));
  const seed='aglit-drive-v1\0'+ownerId+'\0'+portableProjectKey(name);
  for(let attempt=0;attempt<=occupied.size;attempt++) {
    const digest=createHash('sha256').update(seed+(attempt?'\0reuse\0'+attempt:'')).digest('hex');
    const id=digest.slice(0,8)+'-'+digest.slice(8,12)+'-5'+digest.slice(13,16)+'-a'+digest.slice(17,20)+'-'+digest.slice(20,32);
    if(!occupied.has(id))return id;
  }
  throw Error('A new project identity is unavailable');
}
function canonicalFolderSource(scope:FolderSyncScope,folder:Folder,group:Group,employeeId=scope.employeeId):Folder {
  const original=group.source.device_id===scope.deviceId&&group.source.employee_id===employeeId&&group.source.folder_id===folder.id;
  if(group.source.device_id===scope.deviceId&&!original)throw Error('The original project source is already registered on this computer');
  return {...config(folder),role:original?'share':'follow',source:original?undefined:group.source};
}

/** Account metadata selects membership; file bytes use only sealed device transport. */
export class AccountFolderSync {
  error?:string;
  private cache?:{owner:string;session:string;at:number;registry:Registry};
  private timer?:ReturnType<typeof setInterval>;
  private driveWatch?:FSWatcher;
  private discoveryTimer?:ReturnType<typeof setTimeout>;
  private queue:Promise<unknown>=Promise.resolve();
  private peerEmployees=new Map<string,{id:string;until:number}>();
  constructor(private storage:FileStorageManager,private engine:FolderSyncCore,
    private localScope:()=>Promise<FolderSyncScope>, private drive?:AglitProjectDrive){}
  private async api(method:'GET'|'PUT',group?:string,body?:unknown) {
    const owner=await currentModelOwner(this.storage);
    const url=new URL('/api/users/me/folder-sync/groups'+(group?'/'+encodeURIComponent(group):''),getPublicApiBaseUrl());
    const response=await fetch(url,{method,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000),
      headers:{...Object.fromEntries(new Headers(createBearerAuthHeaders(owner.token)).entries()),'content-type':'application/json'},
      ...(body?{body:JSON.stringify(body)}:{})});
    const reader=response.body?.getReader();if(!reader)throw Error('Account folder registry unavailable');
    const chunks:Uint8Array[]=[];let size=0;
    try{for(;;){const n=await reader.read();if(n.done)break;size+=n.value.length;if(size>4*1024*1024)throw Error('Account folder metadata is too large');chunks.push(n.value);}}
    finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
    if(!response.ok)throw Error('Account folder registry rejected the request (HTTP '+response.status+')');
    const result=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const current=await currentModelOwner(this.storage);
    if(current.ownerId!==owner.ownerId||current.sessionId!==owner.sessionId)throw Error('Synchronization account changed');
    return {owner,result};
  }
  async snapshot(force=false):Promise<Registry>{
    const owner=await currentModelOwner(this.storage);
    if(!force&&this.cache?.owner===owner.ownerId&&this.cache.session===owner.sessionId&&Date.now()-this.cache.at<15000)return this.cache.registry;
    const {result}=await this.api('GET');const data=result as Registry;
    if(!Array.isArray(data.groups)||!Array.isArray(data.devices)||!Array.isArray(data.teams))throw Error('Invalid account folder registry');
    for(const d of data.devices)if(keyFingerprint(d.public_key)!==d.identity_fingerprint)throw Error('Account device identity changed');
    const identity=await readRemoteDeviceIdentity(this.storage.userDataPath),device=getLocalSessionDeviceId();
    if(!data.devices.some(d=>d.device_id===device&&d.identity_fingerprint===identity.fingerprint))throw Error('Original enrolled account computer required');
    if(this.cache?.owner===owner.ownerId&&this.cache.session===owner.sessionId)
      for(const group of this.cache.registry.groups){const i=data.groups.findIndex(g=>g.id===group.id);
        if(i<0)data.groups.push(group);else if(data.groups[i].updated_at<group.updated_at)data.groups[i]=group;}
    this.cache={owner:owner.ownerId,session:owner.sessionId,at:Date.now(),registry:data};return data;
  }
  private serialize<T>(action:()=>Promise<T>):Promise<T>{
    const next=this.queue.catch(()=>undefined).then(action);this.queue=next;return next;
  }
  async configure(scope:FolderSyncScope,folders:Folder[],teamId?:string){
    return this.serialize(()=>this.configureNow(scope,folders,teamId));
  }
  async rebind(scope:FolderSyncScope,groupId:string,target:string,teamId?:string){
    return this.serialize(async()=>{
      const registry=await this.snapshot(true);
      const group=registry.groups.find(value=>value.id===groupId&&value.team_id===teamId&&!value.deleted);
      if(!group)throw Error('Choose an existing project in this account and team');
      const records=managementRecords(await this.engine.records(),scope,teamId);
      const record=records.find(value=>value.folder.account_group_id===groupId);
      if(!record)throw Error('Original local project binding required');
      // This changes only the local source path. The shared group and peer
      // registration are immutable and are never replaced by an adoption.
      return this.engine.rebind(record.scope,record.folder.id,target);
    });
  }
  /** Read and update inside the same owner queue so concurrent initializations
   * and renames cannot drop another registered project. */
  async project(scope:FolderSyncScope,input:{path:string;name?:string;initialize?:boolean;rename?:boolean},teamId?:string):Promise<Folder>{
    return this.serialize(async()=>{
      const records=managementRecords(await this.engine.records(),scope,teamId);
      const driveGroup=await this.drive?.groupAt(scope.ownerId,input.path);
      let existing:FolderSyncRecord|undefined;
      for(const record of records){
        const directory=record.folder.path||this.engine.locations(record.employeeId,record.folder.id).source;
        try{if(driveGroup&&record.folder.account_group_id===driveGroup || await realpath(directory)===input.path){existing=record;break;}}catch{/* Unavailable paths are not matched by name. */}
      }
      if(input.rename&&!existing?.folder.account_group_id)throw Error('Initialize this project before renaming it');
      if(existing&&!existing.folder.account_group_id&&existing.folder.role!=='share')throw Error('Initialize this project on its original source computer');
      const retained=driveGroup&&!existing?(await this.snapshot(true)).groups.find(group=>group.id===driveGroup&&group.team_id===teamId):undefined;
      const retainedSource=retained&&retained.source.device_id===scope.deviceId;
      const folder:Folder=existing?{...config(existing.folder),...(existing.folder.path?{path:input.path}:{}),
        ...(input.name?{name:input.name}:{}),...(input.initialize?{enabled:true}:{}),
        account_group_id:existing.folder.account_group_id||randomUUID()}:
        {id:retainedSource?retained!.source.folder_id:randomUUID(),account_group_id:retained?.id??randomUUID(),name:input.name||retained?.name||(basename(input.path)||'Project').slice(0,100),
          role:retained&&!retainedSource?'follow':'share',path:input.path,enabled:true,excludes:retained?.excludes??[],...(retained&&!retainedSource?{source:retained.source}:{}),...(teamId?{team_id:teamId}:{})};
      const folders=records.map(record=>config(record.folder));
      const index=folders.findIndex(value=>value.id===folder.id);
      if(index<0)folders.push(folder);else folders[index]=folder;
      await this.configureNow(scope,folders,teamId,{folderId:folder.id,registration:!existing&&!retained});
      return folder;
    });
  }
  /** Explicit owner removal tombstones registration; source/recovery bytes remain. */
  async removeProject(scope:FolderSyncScope,groupId:string,teamId?:string){
    return this.serialize(async()=>{
      const current=async()=>{const own=await this.localScope();if(own.ownerId!==scope.ownerId||own.deviceId!==scope.deviceId)throw Error('Project account changed');};
      await current();
      if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(groupId))throw Error('Registered project required');
      const registry=await this.snapshot(true);await current();
      const group=registry.groups.find(value=>value.id===groupId&&value.team_id===teamId);
      if(!group)throw Error('Registered project is unavailable in this account and team');
      const records=managementRecords(await this.engine.records(),scope,teamId);
      if(records.some(record=>record.folder.account_group_id===groupId)){
        await this.configureNow(scope,records.filter(record=>record.folder.account_group_id!==groupId).map(record=>config(record.folder)),teamId,{folderId:'',registration:false});
      }else if(!group.deleted){
        const {id,updated_at,...body}=group;
        await current();const saved=(await this.api('PUT',id,{...body,enabled:false,deleted:true})).result as Group;
        registry.groups[registry.groups.findIndex(value=>value.id===id)]=saved;
      }
      await current();this.error=undefined;return {id:group.id,name:group.name};
    });
  }
  private async configureNow(scope:FolderSyncScope,folders:Folder[],teamId?:string,intent?:FolderChangeIntent){
      const records=await this.engine.records();
      const {before,batches}=configurationBatches(records,scope,folders,config,teamId);
      const managed=[...before.map(r=>r.folder),...folders].some(f=>f.account_group_id);
      const registry=managed?await this.snapshot(true):undefined;
      let joined:Group|undefined;
      if(intent?.registration) {
        const target=folders.find(folder=>folder.id===intent.folderId);
        if(!target?.account_group_id)throw Error('Account project registration required');
        joined=registry?.groups.find(group=>group.id===target.account_group_id);
        if(joined) {
          if(joined.deleted||joined.team_id!==teamId||portableProjectKey(joined.name)!==portableProjectKey(target.name))
            throw Error('Project list changed; discovery will retry');
          // Joining never rewrites an existing project's name, pause or source.
          const employeeId=before.find(record=>record.folder.id===target.id&&record.folder.account_group_id===target.account_group_id)?.employeeId??scope.employeeId;
          Object.assign(target,canonicalFolderSource(scope,target,joined,employeeId),{name:joined.name,enabled:joined.enabled,excludes:joined.excludes});
        }
      }
      for(const folder of [...before.map(record=>record.folder),...folders].filter(folder=>folder.account_group_id)){
        const group=registry!.groups.find(group=>group.id===folder.account_group_id);
        if(folder.team_id!==teamId||group&&group.team_id!==teamId)throw Error('Project belongs to another team');
        if(teamId&&!registry!.teams.some(team=>team.team_id===teamId&&team.device_ids.includes(group?.source.device_id??scope.deviceId)))throw Error('Original source is not enrolled in the selected owned team');
      }
      for(const batch of batches)await this.engine.configure(batch.scope,batch.folders);
      if(!registry)return;
      for(const folder of folders.filter(f=>f.account_group_id)){
        if(intent&&(folder.id!==intent.folderId||intent.registration&&joined?.id===folder.account_group_id))continue;
        const id=folder.account_group_id!,previous=registry.groups.find(g=>g.id===id);
        let group:Omit<Group,'updated_at'>;
        if(previous)group={...previous,name:folder.name,enabled:folder.enabled,deleted:false,excludes:folder.excludes};
        else{
          if(folder.role!=='share')throw Error('Start an account group from its original folder');
          const identity=await readRemoteDeviceIdentity(this.storage.userDataPath);
          group={id,name:folder.name,employee_id:scope.employeeId,enabled:folder.enabled,deleted:false,excludes:folder.excludes,...(teamId?{team_id:teamId}:{}),
            source:{device_id:scope.deviceId,employee_id:scope.employeeId,folder_id:folder.id,identity_fingerprint:identity.fingerprint}};
        }
        const {id:unused,updated_at:unusedDate,...body}=group as Group;
        const saved=(await this.api('PUT',id,body)).result as Group;
        const index=registry.groups.findIndex(g=>g.id===id);if(index<0)registry.groups.push(saved);else registry.groups[index]=saved;
      }
      for(const record of before)if(record.folder.account_group_id&&!folders.some(f=>f.account_group_id===record.folder.account_group_id)){
        const group=registry.groups.find(g=>g.id===record.folder.account_group_id);if(!group)continue;
        const {id,updated_at,...body}=group;
        const saved=(await this.api('PUT',id,{...body,enabled:false,deleted:true})).result as Group;
        registry.groups[registry.groups.findIndex(g=>g.id===id)]=saved;
      }
      this.error=undefined;
  }
  /** Ordinary filesystem copies/links are the drive's registration operation. */
  private async discoverDrive(scope:FolderSyncScope,registry:Registry) {
    const drive=this.drive!;
    const entries=await Promise.all((await drive.entries(scope.ownerId)).map(async entry=>({...entry,knownGroup:await drive.groupAt(scope.ownerId,entry.path)})));
    // Apply retained-inode renames before a fresh folder reuses their old name.
    entries.sort((a,b)=>Number(Boolean(b.knownGroup))-Number(Boolean(a.knownGroup)));
    for(const entry of entries) {
      const name=projectFolderName(await drive.discoveredName(scope.ownerId,entry.knownGroup,entry));
      const records=managementRecords(await this.engine.records(),scope);
      const knownGroup=entry.knownGroup;
      let existing=records.find(record=>record.folder.account_group_id===knownGroup);
      if(!existing)for(const record of records) {
        if(record.folder.account_group_id&&!knownGroup)continue;
        try {if(await realpath(record.folder.path||this.engine.locations(record.employeeId,record.folder.id).source)===entry.path){existing=record;break;}}catch { /* A renamed directory is matched by its retained inode above. */ }
      }
      if(existing) {
        const group=registry.groups.find(group=>group.id===existing!.folder.account_group_id);
        const canonical=group?canonicalFolderSource(existing.scope,existing.folder,group,existing.employeeId):config(existing.folder);
        const sourceMatches=existing.folder.role===canonical.role&&JSON.stringify(existing.folder.source??null)===JSON.stringify(canonical.source??null);
        if(existing.folder.name===name && (!existing.folder.path||existing.folder.path===entry.path) && group && sourceMatches)continue;
        const rename=name!==existing.folder.name&&(!group||name!==group.name);
        const folders=records.map(record=>record===existing?{...canonical,name:rename?name:group?.name??name,...(record.folder.path?{path:entry.path}:{})}:config(record.folder));
        await this.configureNow(scope,folders,undefined,existing.folder.account_group_id?{folderId:existing.folder.id,registration:!rename}:undefined);
        registry=await this.snapshot();
        continue;
      }
      if(knownGroup && registry.groups.some(group=>group.id===knownGroup&&(group.team_id||group.deleted||!group.enabled)))continue;
      const matching=registry.groups.filter(group=>!group.deleted&&!group.team_id&&projectFolderName(group.name).toLowerCase()===name.toLowerCase());
      if(matching.length>1)throw Error('Two shared projects use the drive folder '+name);
      const group=matching[0];
      // Concurrent first copies select one account identity. The account service
      // still admits the original source identity before publishing its bytes.
      // Renames retain their ID, so an old name must skip that occupied ID.
      // Identical current catalogs still converge on the same next free ID.
      const groupId=group?.id??unusedDriveGroupId(scope.ownerId,name,registry.groups);
      const folder:Folder={id:randomUUID(),account_group_id:groupId,name:group?.name??name,
        enabled:group?.enabled??true,role:group&&group.source.device_id!==scope.deviceId?'follow':'share',
        path:entry.path,excludes:group?.excludes??[],...(group&&group.source.device_id!==scope.deviceId?{source:group.source}:{})};
      await this.configureNow(scope,[...records.map(record=>config(record.folder)),folder],undefined,{folderId:folder.id,registration:true});
      registry=await this.snapshot();
    }
  }
  async reconcile(){
    return this.serialize(async()=>{
      const own=await this.localScope();
      let registry=await this.snapshot(true);
      if(this.drive) {
        await this.discoverDrive(own,registry);
        registry=await this.snapshot(true);
      }
      const records=await this.engine.records();
      const batches=new Map<string,{scope:FolderSyncScope;folders:Folder[]}>();
      for(const group of registry.groups){
        if(!registry.devices.some(d=>d.device_id===group.source.device_id&&d.identity_fingerprint===group.source.identity_fingerprint))continue;
        const existing=records.find(r=>r.scope.ownerId===own.ownerId&&r.folder.account_group_id===group.id);
        if(group.source.device_id===own.deviceId&&!existing)continue; // Never invent a source path.
        if(group.deleted&&!existing)continue;
        const enrolled=!group.team_id||registry.teams.some(team=>team.team_id===group.team_id&&team.device_ids.includes(own.deviceId));
        if(!existing&&!enrolled)continue;
        const scope=existing?.scope??own; // The replica retains its own installed employee identity.
        const key=scope.employeeId+'\0'+scope.employeeId;
        let batch=batches.get(key);
        if(!batch){batch={scope,folders:records.filter(r=>r.scope.ownerId===scope.ownerId&&r.employeeId===scope.employeeId&&r.scope.employeeId===scope.employeeId).map(r=>config(r.folder))};batches.set(key,batch);}
        if(group.deleted){batch.folders=batch.folders.filter(folder=>folder.account_group_id!==group.id);continue;}
        const folder:Folder=existing?{...config(existing.folder),name:group.name,enabled:group.enabled&&!group.deleted&&enrolled,excludes:group.excludes,...(group.team_id?{team_id:group.team_id}:{})}:
          {id:group.id+'.'+own.deviceId,name:group.name,role:'follow',enabled:group.enabled&&!group.deleted&&enrolled,excludes:group.excludes,
            source:group.source,account_group_id:group.id,...(group.team_id?{team_id:group.team_id}:{})};
        const i=batch.folders.findIndex(f=>f.id===folder.id);if(i<0)batch.folders.push(folder);else batch.folders[i]=folder;
      }
      for(const batch of batches.values()){
        const prior=records.filter(r=>r.scope.ownerId===batch.scope.ownerId&&r.employeeId===batch.scope.employeeId&&r.scope.employeeId===batch.scope.employeeId).map(r=>config(r.folder));
        if(JSON.stringify(prior)!==JSON.stringify(batch.folders))await this.engine.configure(batch.scope,batch.folders);
      }
      this.error=undefined;
    }).catch(error=>{this.error=error instanceof Error?error.message:'Account folder synchronization unavailable';throw error;});
  }
  async admission(groupId:string){
    const registry=await this.snapshot(),scope=await this.localScope();
    const group=registry.groups.find(g=>g.id===groupId&&g.enabled&&!g.deleted);
    const record=(await this.engine.records()).find(r=>r.scope.ownerId===scope.ownerId&&r.folder.account_group_id===groupId&&r.folder.enabled);
    if(!group||!record)throw Error('Account folder is not enabled on this computer');
    if(group.team_id&&!registry.teams.some(team=>team.team_id===group.team_id&&team.device_ids.includes(scope.deviceId)))throw Error('Computer is not enrolled in the project team');
    return {registry,record};
  }
  async peers(record:FolderSyncRecord,peers:RuntimeApi.FolderSyncSource[]){
    const {registry}=await this.admission(record.folder.account_group_id!);
    const registered=new Map(registry.devices.map(device=>[device.device_id,device.identity_fingerprint]));
    const source=record.folder.source;
    if(source&&registered.get(source.device_id)!==source.identity_fingerprint)throw Error('Configured source identity is no longer enrolled');
    const unique=new Map<string,RuntimeApi.FolderSyncSource>();
    for(const peer of peers)if(peer.device_id!==record.scope.deviceId&&registered.get(peer.device_id)===peer.identity_fingerprint)
      if(!unique.has(peer.device_id)||peer===source)unique.set(peer.device_id,peer);
    // A new replica has not learned the document's members yet. Discover other
    // enrolled account computers without requiring the original source online.
    // The receiving device still admits the exact account group and resolves its
    // own installed employee and local folder before accepting any file bytes.
    const group=registry.groups.find(group=>group.id===record.folder.account_group_id);
    const team=group?.team_id?registry.teams.find(team=>team.team_id===group.team_id):undefined;
    for(const device of registry.devices) {
      if(device.device_id===record.scope.deviceId||unique.has(device.device_id)||
        group?.team_id&&!team?.device_ids.includes(device.device_id))continue;
      unique.set(device.device_id,{device_id:device.device_id,identity_fingerprint:device.identity_fingerprint,
        employee_id:record.scope.employeeId,folder_id:record.folder.account_group_id!+'.'+device.device_id});
    }
    return [...unique.values()];
  }
  async request(record:FolderSyncRecord,input:unknown,authentication?:{challenge_id:string;code:string}){
    const {registry}=await this.admission(record.folder.account_group_id!);
    const peer=record.folder.source;
    const target=peer&&registry.devices.find(d=>d.device_id===peer.device_id&&d.identity_fingerprint===peer.identity_fingerprint);
    if(!target)throw Error('Enrolled account peer is unavailable');
    const endpoint={device_id:target.device_id,identity_fingerprint:target.identity_fingerprint};
    const key=record.scope.ownerId+':'+target.device_id+':'+target.identity_fingerprint;
    let employee=this.peerEmployees.get(key);
    if(!employee||employee.until<Date.now()){
      const roster=await requestPrivateDevice(privateAccountDeviceChannel(this.storage,endpoint),'listAgents',{},AbortSignal.timeout(15000),authentication);
      if(!roster.ok){await roster.body?.cancel();throw Error('Private peer employee discovery denied (HTTP '+roster.status+')');}
      const reader=roster.body?.getReader();if(!reader)throw Error('Missing private peer employee inventory');
      const chunks:Uint8Array[]=[];let size=0;
      try{for(;;){const next=await reader.read();if(next.done)break;size+=next.value.byteLength;
        if(size>262144)throw Error('Private peer employee inventory exceeds limits');chunks.push(next.value);}}
      finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
      const view=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const installed=view.installedEmployeeId??(Array.isArray(view.agents)&&view.agents.length===1?view.agents[0]?.id:undefined);
      if(typeof installed!=='string'||!installed||installed.length>128||!Array.isArray(view.agents)||view.agents.length>100||
        !view.agents.some((value:{id?:unknown})=>value?.id===installed))throw Error('Original installed peer employee unavailable');
      employee={id:installed,until:Date.now()+15000};this.peerEmployees.set(key,employee);
    }
    const response=await requestPrivateDevice(privateAccountDeviceChannel(this.storage,endpoint,{employeeId:employee.id}),
      'exchangeFolderSync',{...input as Record<string,unknown>,account_group_id:record.folder.account_group_id},AbortSignal.timeout(60000),authentication);
    const reader=response.body?.getReader();if(!reader)throw Error('Missing private folder response');
    const chunks:Uint8Array[]=[];let size=0;
    try{for(;;){const next=await reader.read();if(next.done)break;size+=next.value.byteLength;
      if(size>512*1024)throw Error('Private folder response exceeds limits');chunks.push(next.value);}}
    finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
    const result=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(!response.ok){
      const reason=typeof result?.error==='string'&&/^[A-Za-z ;]{1,160}$/.test(result.error)?': '+result.error:'';
      throw Error('Private tunnel rejected folder synchronization (HTTP '+response.status+')'+reason);
    }
    return result;
  }
  private catalogUpdate?: Promise<void>;
  private syncProviderCatalogs() {
    if (!this.catalogUpdate) this.catalogUpdate = currentModelOwner(this.storage)
      .then(owner => userModelConnections(this.storage, owner.email))
      .then(service => service.syncPeerCatalogs()).catch(() => undefined)
      .finally(() => { this.catalogUpdate = undefined; });
  }
  start(){if(this.timer)return;this.syncProviderCatalogs();void this.reconcile().catch(()=>undefined);
    if(this.drive)void this.drive.entries('').then(()=>{
      if(!this.timer)return;
      const watcher=watch(this.drive!.root,{persistent:false},()=>{
        clearTimeout(this.discoveryTimer);
        this.discoveryTimer=setTimeout(()=>void this.reconcile().catch(()=>undefined),500);this.discoveryTimer.unref();
      });
      this.driveWatch=watcher;
      watcher.on('error',()=>{watcher.close();if(this.driveWatch===watcher)this.driveWatch=undefined;});
    }).catch(()=>undefined);
    this.timer=setInterval(()=>{this.syncProviderCatalogs();void this.reconcile().catch(()=>undefined);},30000+Math.floor(Math.random()*5000));this.timer.unref();}
  stop(){clearInterval(this.timer);clearTimeout(this.discoveryTimer);this.driveWatch?.close();this.driveWatch=undefined;this.timer=undefined;}
}
