import { createHash, createPublicKey } from 'node:crypto';
import { configurationBatches } from './folder-sync-management.cjs';
import type { RuntimeApi } from '@aglit-ai/types';
import type { PublicApiSchemaResponseBody } from '@aglit-ai/types/generated/public-api-types';
import { signedManagedDeviceRequest } from '@aglit-ai/crypto/managed-device-request';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { getPublicApiBaseUrl } from '../../config/remote-config';
import { createBearerAuthHeaders } from '../../utils/public-api-client';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from '../provider/user-model-connections';
import { readRemoteDeviceIdentity } from '../remote/remote-device-identity';
import type { FolderSyncCore, FolderSyncScope, FolderSyncRecord } from './folder-sync-core.cjs';

type Registry = PublicApiSchemaResponseBody<'/api/users/me/folder-sync/groups','get'>;
type Group = Registry['groups'][number];
type Folder = RuntimeApi.FolderSyncFolder;
const config=(f:Folder):Folder=>({id:f.id,name:f.name,role:f.role,enabled:f.enabled,excludes:f.excludes,
  ...(f.team_id?{team_id:f.team_id}:{}),...(f.path?{path:f.path}:{}),...(f.source?{source:f.source}:{}),...(f.account_group_id?{account_group_id:f.account_group_id}:{})});
const keyFingerprint=(key:string)=>createHash('sha256').update(createPublicKey(key).export({type:'spki',format:'der'})).digest('hex');

/** Account metadata selects membership; file bytes use only sealed device transport. */
export class AccountFolderSync {
  error?:string;
  private cache?:{owner:string;session:string;at:number;registry:Registry};
  private timer?:ReturnType<typeof setInterval>;
  private queue:Promise<unknown>=Promise.resolve();
  constructor(private storage:FileStorageManager,private engine:FolderSyncCore,
    private localScope:()=>Promise<FolderSyncScope>){}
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
    return this.serialize(async()=>{
      const records=await this.engine.records();
      const {before,batches}=configurationBatches(records,scope,folders,config,teamId);
      const managed=[...before.map(r=>r.folder),...folders].some(f=>f.account_group_id);
      const registry=managed?await this.snapshot(true):undefined;
      for(const folder of [...before.map(record=>record.folder),...folders].filter(folder=>folder.account_group_id)){
        const group=registry!.groups.find(group=>group.id===folder.account_group_id);
        if(folder.team_id!==teamId||group&&group.team_id!==teamId)throw Error('Project belongs to another team');
        if(teamId&&!registry!.teams.some(team=>team.team_id===teamId&&team.device_ids.includes(group?.source.device_id??scope.deviceId)))throw Error('Original source is not enrolled in the selected owned team');
      }
      for(const batch of batches)await this.engine.configure(batch.scope,batch.folders);
      if(!registry)return;
      for(const folder of folders.filter(f=>f.account_group_id)){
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
    });
  }
  async reconcile(){
    return this.serialize(async()=>{
      const registry=await this.snapshot(true),own=await this.localScope();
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
  async request(record:FolderSyncRecord,input:unknown){
    const {registry}=await this.admission(record.folder.account_group_id!);
    const peer=record.folder.source;
    const target=peer&&registry.devices.find(d=>d.device_id===peer.device_id&&d.identity_fingerprint===peer.identity_fingerprint);
    if(!target)throw Error('Enrolled account peer is unavailable');
    const identity=await readRemoteDeviceIdentity(this.storage.userDataPath);
    return signedManagedDeviceRequest({baseUrl:getPublicApiBaseUrl(),
      path:'/remote-access/api/folder-sync/groups/'+record.folder.account_group_id+'/exchange',method:'POST',
      deviceId:record.scope.deviceId,privateKey:identity.key.export({type:'pkcs8',format:'pem'}).toString(),
      targetDeviceId:target.device_id,targetPublicKey:target.public_key,body:input as Record<string,unknown>,timeoutMs:60000});
  }
  start(){if(this.timer)return;void this.reconcile().catch(()=>undefined);
    this.timer=setInterval(()=>void this.reconcile().catch(()=>undefined),30000+Math.floor(Math.random()*5000));this.timer.unref();}
  stop(){clearInterval(this.timer);this.timer=undefined;}
}
