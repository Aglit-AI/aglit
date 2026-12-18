import { watch, type FSWatcher } from 'node:fs';
import { projectRepositoryIdentity } from './project-pipeline-repository';
import { ensureProjectCredentialFolder } from './credential-folder-files';
import { projectFolderName, type AglitProjectDrive } from './aglit-project-drive.cjs';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename } from 'node:path';
import { createHash, createPublicKey, randomUUID } from 'node:crypto';
import Ajv from 'ajv';
import { configurationBatches, managementRecords } from './folder-sync-management.cjs';
import type { RuntimeApi } from '@aglit-ai/types';
import { RUNTIME_API_COMPONENT_SCHEMAS } from '@aglit-ai/types/generated/runtime-api-types';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { getPublicApiBaseUrl } from '../../config/remote-config';
import { createBearerAuthHeaders } from '../../utils/public-api-client';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner, userModelConnections } from '../provider/user-model-connections';
import { followAccountRevisions } from '../remote/account-notification-revisions';
import { readEnrolledAccountDevices } from '../remote/personal-device-enrollment';
import { currentEnrollmentTeam } from '../remote/team-enrollment-trust';
import { readRemoteDeviceIdentity } from '../remote/remote-device-identity';
import { needsProjectPairing } from './project-smb-mounts';
import type { ProjectShareRegistry, FolderSyncScope, FolderSyncRecord } from './project-share-registry.cjs';

type Group = RuntimeApi.AccountFolderGroup;
type Registry = {
  groups: Group[];
  devices: { device_id: string; public_key: string; identity_fingerprint: string; owned: boolean }[];
  teams: { team_id: string; device_ids: string[] }[];
};
type Folder = RuntimeApi.FolderSyncFolder;
type ProjectSourceVerification = {
  /** Extra caller-specific scope check. The mount-source route has none; the record is already scoped to this owner and device. */
  checkRecord?(record: FolderSyncRecord): void;
  foreground?: boolean;
  authentication?: { challenge_id: string; code: string };
};
/** Skipped projects already reported, so a 30-second reconcile does not repeat the warning. */
const skippedNoted=new Set<string>();
type CatalogState = { updated: Record<string, { digest: string; at: string; group: Group }>; tombstones: Group[]; unfollowed: string[] };
// Project definitions never leave the enrolled computers. The original source computer
// is the only authority for its projects and serves them over the encrypted private
// device channel; the account service relays ciphertext and stores no project metadata.
// Removals stay listed as tombstones for 30 days so offline followers learn of them.
const TOMBSTONE_MS = 30 * 24 * 60 * 60_000, PEER_TIMEOUT_MS = 8000, PEER_LIMIT = 64;
// How long a source's last verified catalog keeps its projects mounted while it is unreachable.
const PEER_CACHE_MS = 14 * 24 * 60 * 60_000;
const catalogAjv = new Ajv({ strict: false });
catalogAjv.addFormat('uuid', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
catalogAjv.addFormat('date-time', { type: 'string', validate: (value: string) => Number.isFinite(Date.parse(value)) });
const validCatalog = catalogAjv.compile({ $ref: '#/components/schemas/AccountFolderCatalog',
  components: { schemas: RUNTIME_API_COMPONENT_SCHEMAS } });
type FolderChangeIntent = {folderId:string;registration:boolean};
const config=(f:Folder):Folder=>({id:f.id,name:f.name,role:f.role,enabled:f.enabled,excludes:f.excludes,
  ...(f.team_id?{team_id:f.team_id}:{}),...(f.path?{path:f.path}:{}),...(f.source?{source:f.source}:{}),...(f.account_group_id?{account_group_id:f.account_group_id}:{})});
// Without the account stream's revisions, metadata is re-read every 5 minutes, the
// same cadence that renews provider grants while the stream is connected. Local
// drive changes and pushed revisions still refresh at once. A failed read backs off
// from 30 s to the same bound instead of retrying every 30 s.
const ACCOUNT_FALLBACK_MS=5*60_000,RETRY_BASE_MS=30_000;
const signInRequired = (error: unknown) =>
  error instanceof Error && 'code' in error && error.code === 'MODEL_OWNER_SIGN_IN_REQUIRED';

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
  private cache?:{owner:string;session:string;device:string;at:number;registry:Registry};
  private pendingSnapshot?: {owner:string;session:string;device:string;read:Promise<Registry>};

  private invalidateSnapshot() {
    this.cache = undefined;
    this.pendingSnapshot = undefined;
  }
  // Last verified catalog from each enrolled peer. Persisted per owner so a restart,
  // sleep or network change does not forget followed projects until every source
  // answers again; each entry stays bound to the source's identity fingerprint and
  // snapshot() re-checks it against the current enrolled roster.
  private peers=new Map<string,{owner:string;groups:Group[];fingerprint?:string;at?:number}>();
  private peersLoaded=new Set<string>();
  private async loadPeers(ownerId:string){
    if(this.peersLoaded.has(ownerId))return;
    this.peersLoaded.add(ownerId);
    const saved=await this.storage.get<Record<string,{groups:Group[];fingerprint:string;at:number}>>('folder-sync/peers',ownerId).catch(()=>undefined);
    if(!saved||typeof saved!=='object')return;
    for(const [peer,entry] of Object.entries(saved)){
      if(this.peers.has(peer)||!entry||typeof entry.fingerprint!=='string'||typeof entry.at!=='number')continue;
      if(Date.now()-entry.at>PEER_CACHE_MS||!validCatalog({groups:entry.groups}))continue;
      if(entry.groups.some(group=>group.source.device_id!==peer||group.source.identity_fingerprint!==entry.fingerprint))continue;
      this.peers.set(peer,{owner:ownerId,groups:entry.groups,fingerprint:entry.fingerprint,at:entry.at});
    }
  }
  private async savePeers(ownerId:string){
    const out:Record<string,{groups:Group[];fingerprint:string;at:number}>={};
    for(const [peer,known] of this.peers)if(known.owner===ownerId&&known.fingerprint&&known.at)
      out[peer]={groups:known.groups,fingerprint:known.fingerprint,at:known.at};
    await this.storage.put('folder-sync/peers',ownerId,out).catch(error=>
      console.warn('[account-folder-sync] peer catalog cache not saved',{error:error instanceof Error?error.message:String(error)}));
  }
  private stopSync?: () => void;
  private queue:Promise<unknown>=Promise.resolve();
  constructor(private storage:FileStorageManager,private engine:ProjectShareRegistry,
    private localScope:()=>Promise<FolderSyncScope>, private drive?:AglitProjectDrive){}
  private async catalogState(ownerId:string):Promise<CatalogState>{
    const saved=await this.storage.get<CatalogState>('folder-sync/catalog',ownerId);
    return {updated:saved?.updated&&typeof saved.updated==='object'?saved.updated:{},
      tombstones:Array.isArray(saved?.tombstones)?saved!.tombstones:[],
      unfollowed:Array.isArray(saved?.unfollowed)?saved!.unfollowed.filter(id=>typeof id==='string'):[]};
  }
  private async saveCatalogState(ownerId:string,state:CatalogState){
    await this.storage.put('folder-sync/catalog',ownerId,state);
  }
  // Peer catalog reads run outside the configuration queue; every read-modify-write
  // of the local catalog state goes through this lock so none is lost.
  private stateLock:Promise<unknown>=Promise.resolve();
  private withCatalogState<T>(action:()=>Promise<T>):Promise<T>{
    const next=this.stateLock.catch(()=>undefined).then(action);this.stateLock=next;return next;
  }
  /** Projects whose original source is this computer, and its recent removals.
   * Built from local registrations only; local paths never leave the computer.
   * A project that disappears from the local registrations becomes a tombstone. */
  ownGroups():Promise<Group[]>{
    return this.withCatalogState(()=>this.ownGroupsNow());
  }
  private async ownGroupsNow(forPeer=false):Promise<Group[]>{
    const owner=await currentModelOwner(this.storage),device=getLocalSessionDeviceId();
    const identity=await readRemoteDeviceIdentity(this.storage.userDataPath);
    const state=await this.catalogState(owner.ownerId),now=new Date().toISOString();
    let changed=false;const groups:Group[]=[];
    for(const record of await this.engine.records()){
      const folder=record.folder;
      if(record.scope.ownerId!==owner.ownerId||record.scope.deviceId!==device||folder.role!=='share'||!folder.account_group_id)continue;
      const body:Omit<Group,'updated_at'>={id:folder.account_group_id,name:folder.name,employee_id:record.employeeId,enabled:folder.enabled,deleted:false,
        source:{device_id:device,employee_id:record.employeeId,folder_id:folder.id,identity_fingerprint:identity.fingerprint},
        excludes:folder.excludes,...(folder.team_id?{team_id:folder.team_id}:{})};
      const digest=createHash('sha256').update(JSON.stringify(body)).digest('hex');
      let entry=state.updated[body.id];
      if(entry?.digest!==digest){entry={digest,at:now,group:{...body,updated_at:now}};state.updated[body.id]=entry;changed=true;}
      // Pause followers while a registered source is missing. Never remove its
      // registration or persist this temporary state in the owner's catalog.
      if(forPeer && folder.enabled && folder.path){
        const missing=await lstat(folder.path).then(()=>false,
          error=>error.code==='ENOENT'||error.code==='ENOTDIR');
        if(missing){groups.push({...entry.group,enabled:false});continue;}
      }
      groups.push(entry.group);
    }
    const live=new Set(groups.map(group=>group.id));
    for(const [id,entry] of Object.entries(state.updated))if(!live.has(id)){
      delete state.updated[id];changed=true;
      state.tombstones=[...state.tombstones.filter(group=>group.id!==id),{...entry.group,enabled:false,deleted:true,updated_at:now}];
    }
    const tombstones=state.tombstones.filter(group=>!live.has(group.id)&&Date.now()-Date.parse(group.updated_at)<TOMBSTONE_MS);
    if(tombstones.length!==state.tombstones.length){state.tombstones=tombstones;changed=true;}
    if(changed)await this.saveCatalogState(owner.ownerId,state);
    return [...groups,...tombstones];
  }
  /** Tells this account's computers to re-read catalogs. The notice carries no data. */
  private async announceChange(){
    this.invalidateSnapshot();
    try{
      const owner=await currentModelOwner(this.storage);
      const response=await fetch(new URL('/api/users/me/folder-sync/changed',getPublicApiBaseUrl()),{method:'POST',
        redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000),headers:createBearerAuthHeaders(owner.token)});
      await response.body?.cancel();
    }catch{/* Followers still converge on their next revision, reconnect or fallback read. */}
  }
  /** Bind each sealed catalog to the original source key and its current enrollment. */
  async snapshot(force=false):Promise<Registry>{
    const owner=await currentModelOwner(this.storage);
    const device = getLocalSessionDeviceId();
    const scope = {owner:owner.ownerId, session:owner.sessionId, device};
    const matches = (value: typeof scope) => value.owner === scope.owner &&
      value.session === scope.session && value.device === device;
    if (!force && this.cache && matches(this.cache) && Date.now()-this.cache.at < 15000)
      return this.cache.registry;

    // Each mount rechecks authorization every second. After an expiry, share
    // the inventory build, not the per-mount source, key or policy decision.
    const pending = this.pendingSnapshot;
    if (!force && pending && matches(pending)) return pending.read;
    this.invalidateSnapshot();
    const entry = {...scope, read:this.buildSnapshot(scope.owner, scope.session, device)};
    this.pendingSnapshot = entry;
    try {
      const registry = await entry.read;
      // A newer forced read or an invalidation owns the next cache entry.
      if (this.pendingSnapshot === entry) this.cache = {...scope, at:Date.now(), registry};
      return registry;
    } finally {
      if (this.pendingSnapshot === entry) this.pendingSnapshot = undefined;
    }
  }

  private async buildSnapshot(ownerId:string, sessionId:string, device:string):Promise<Registry>{
    const identity=await readRemoteDeviceIdentity(this.storage.userDataPath);
    const roster=await readEnrolledAccountDevices(this.storage, undefined, { view: 'enrollment' });
    const local = roster.find(d => d.deviceId === device && d.owned === true);
    const teamId = local?.employeeTeam?.id;
    if (!teamId) throw Error('Original enrolled account computer required');
    const team = roster.some(d => !d.owned && d.employeeTeam?.id === teamId)
      ? await currentEnrollmentTeam(this.storage, device, 'required') : null;
    const approved = new Map(team?.teamId === teamId
      ? team.computers.map(peer => [peer.deviceId, keyFingerprint(peer.publicKey)] as const) : []);
    const devices:Registry['devices']=[];const teams=new Map<string,string[]>();
    for(const d of roster){
      if(!d.publicKey||!d.employeeTeam?.id)continue;
      if (d.owned !== true && (d.employeeTeam.id !== teamId || approved.get(device) !== identity.fingerprint ||
          !d.publicKeyFingerprint || approved.get(d.deviceId) !== d.publicKeyFingerprint)) continue;
      const fingerprint=keyFingerprint(d.publicKey);
      if(fingerprint!==d.publicKeyFingerprint)throw Error('Account device identity changed');
      devices.push({device_id:d.deviceId,public_key:d.publicKey,identity_fingerprint:fingerprint,owned:d.owned===true});
      teams.set(d.employeeTeam.id,[...(teams.get(d.employeeTeam.id)??[]),d.deviceId]);
    }
    if(!devices.some(d=>d.device_id===device&&d.identity_fingerprint===identity.fingerprint))throw Error('Original enrolled account computer required');
    const enrolled=new Map(devices.map(d=>[d.device_id,d.identity_fingerprint]));
    await this.loadPeers(ownerId);
    const groups=new Map<string,Group>();
    // Two computers can hold one project id (a copy left by the replication era).
    // One computer's removal must not delete the project the other still shares.
    const put=(group:Group)=>{
      const held=groups.get(group.id);
      if(held&&held.source.device_id!==group.source.device_id&&held.deleted!==group.deleted){if(group.deleted)return;}
      groups.set(group.id,group);
    };
    for(const [peer,known] of this.peers){
      if(known.owner!==ownerId||!enrolled.has(peer))continue;
      // A computer vouches only for projects whose original source it is.
      const owned = devices.some(d => d.device_id === peer && d.owned);
      for (const group of known.groups) {
        if (group.source.device_id !== peer || group.source.identity_fingerprint !== enrolled.get(peer)) continue;
        if (group.team_id ? group.team_id === teamId && teams.get(teamId)?.includes(peer) : owned) put(group);
      }
    }
    for(const group of await this.ownGroups())put(group);
    const registry:Registry={groups:[...groups.values()],devices,
      teams:[...teams].map(([team_id,device_ids])=>({team_id,device_ids}))};
    const current=await currentModelOwner(this.storage);
    if(current.ownerId!==ownerId||current.sessionId!==sessionId||getLocalSessionDeviceId()!==device)throw Error('Synchronization account changed');
    return registry;
  }
  /** Reads each online enrolled computer's catalog over the encrypted private device
   * channel. Returns the computers that answered; their catalogs are authoritative. */
  private async refreshPeers(
    registry: Registry, sourceDeviceId?: string, verification?: ProjectSourceVerification,
  ): Promise<Set<string>> {
    const owner=await currentModelOwner(this.storage),own=getLocalSessionDeviceId();
    // A selected, enrolled source can answer even if presence telemetry is stale.
    const roster=await readEnrolledAccountDevices(this.storage, undefined,
      {view:sourceDeviceId?'enrollment':'full'});
    const online=new Set(roster.filter(d=>sourceDeviceId||d.isHealthy!==false).map(d=>d.deviceId));
    const peers=registry.devices.filter(d=>d.device_id!==own&&online.has(d.device_id)&&
      !d.device_id.startsWith('mobile-')&&(!sourceDeviceId||d.device_id===sourceDeviceId)).slice(0,PEER_LIMIT);
    const { requestPrivateDevice } = await import('../provider/remote-model-connection-client');
    const { privateAccountDeviceChannel } = await import('../remote/private-account-device-channel');
    const answered=new Set<string>();let next=0;
    const worker=async()=>{
      while(next<peers.length){
        const peer=peers[next++];
        try{
          const channel=privateAccountDeviceChannel(this.storage,
            {device_id:peer.device_id,identity_fingerprint:peer.identity_fingerprint}, undefined,
            peer.owned ? undefined : () => currentEnrollmentTeam(this.storage, own, 'required'), roster);
          const response=await requestPrivateDevice({...channel,nativeDeviceOnly:true},
            'listFolderSyncCatalog', {version:1}, AbortSignal.timeout(verification?.foreground ? 25000 : PEER_TIMEOUT_MS),
            verification?.authentication, {foreground:verification?.foreground});
          if(!response.ok){console.warn('[account-folder-sync] peer catalog refused',{peer:peer.device_id,status:response.status});await response.body?.cancel().catch(()=>undefined);continue;}
          const data:unknown=await response.json();
          if(!validCatalog(data)){console.warn('[account-folder-sync] peer catalog invalid',{peer:peer.device_id});continue;}
          const groups=(data as {groups:Group[]}).groups;
          if(groups.some(group=>group.source.device_id!==peer.device_id||group.source.identity_fingerprint!==peer.identity_fingerprint)){console.warn('[account-folder-sync] peer catalog source mismatch',{peer:peer.device_id});continue;}
          const current=await currentModelOwner(this.storage);
          if(current.ownerId!==owner.ownerId||current.sessionId!==owner.sessionId)return;
          this.peers.set(peer.device_id,{owner:owner.ownerId,groups,fingerprint:peer.identity_fingerprint,at:Date.now()});answered.add(peer.device_id);
        }catch(error){
          if (verification?.foreground || verification && needsProjectPairing(error)) throw error;
          // An offline or older computer keeps its last known catalog, but say why.
          console.warn('[account-folder-sync] peer catalog unavailable',{peer:peer.device_id,error:error instanceof Error?error.message:String(error)});
        }
      }
    };
    if(!peers.length)console.warn('[account-folder-sync] no online enrolled peers',{registryDevices:registry.devices.length,roster:roster.length,online:online.size});
    // Background discovery runs on every computer. Limit simultaneous relay
    // calls per source without queuing a foreground check behind discovery.
    await Promise.all([worker(),worker()]);
    for(const id of [...this.peers.keys()])if(!registry.devices.some(d=>d.device_id===id))this.peers.delete(id);
    await this.savePeers(owner.ownerId);
    this.invalidateSnapshot();
    return answered;
  }
  /** The peer can see untagged registrations only within the source account. */
  async catalogFor(requester:{deviceId:string;fingerprint:string;sameAccount:boolean}, projectId?: string):Promise<RuntimeApi.AccountFolderCatalog>{
    const registry=await this.snapshot(),own=getLocalSessionDeviceId();
    if(requester.deviceId===own||!registry.devices.some(d=>d.device_id===requester.deviceId&&d.identity_fingerprint===requester.fingerprint))
      throw Error('Enrolled account computer required');
    const shared=registry.teams.filter(team=>team.device_ids.includes(requester.deviceId)&&team.device_ids.includes(own));
    if(!shared.length)throw Error('Enrolled account computer required');
    const catalog = await this.withCatalogState(()=>this.ownGroupsNow(true));
    const personal = requester.sameAccount && registry.devices.some(d => d.device_id === requester.deviceId && d.owned);
    const groups = catalog.filter(group => group.team_id ? shared.some(team => team.team_id === group.team_id) : personal);
    if (!projectId) return { groups };
    const project = groups.find(group => group.id === projectId && group.enabled && !group.deleted);
    if (!project) return { groups: [] };
    const scope = await this.localScope();
    const sources = (await this.engine.records()).filter(({ scope: candidate, folder }) =>
      candidate.ownerId === scope.ownerId && candidate.deviceId === own && folder.enabled &&
      folder.role === 'share' && folder.account_group_id === project.id && folder.id === project.source.folder_id &&
      candidate.employeeId === project.source.employee_id && folder.team_id === project.team_id);
    const directory = sources.length === 1 ? sources[0].folder.path : undefined;
    const repository = directory ? await projectRepositoryIdentity(directory) : undefined;
    return { groups: [project], ...(repository ? { repository_key: createHash('sha256').update(repository).digest('hex') } : {}) };
  }
  /** Projects known to this computer, for its original owner's settings UI. */
  async catalog():Promise<{groups:Group[]}>{
    return {groups:(await this.snapshot()).groups};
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
      if (input.initialize && (existing?.folder.account_group_id || retained) && folder.role === 'share') {
        await ensureProjectCredentialFolder(this.storage.userDataPath, folder.account_group_id!);
      }
      await this.configureNow(scope,folders,teamId,{folderId:folder.id,registration:!existing&&!retained});
      return folder;
    });
  }
  /** Removal on the original source tombstones the project for every computer; on a
   * follower it only stops following there. Source and recovery bytes remain. */
  async removeProject(scope:FolderSyncScope,groupId:string,teamId?:string){
    return this.serialize(async()=>{
      const current=async()=>{const own=await this.localScope();if(own.ownerId!==scope.ownerId||own.deviceId!==scope.deviceId)throw Error('Project account changed');};
      await current();
      if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(groupId))throw Error('Registered project required');
      const registry=await this.snapshot(true);await current();
      const group=registry.groups.find(value=>value.id===groupId&&value.team_id===teamId);
      if(!group)throw Error('Registered project is unavailable in this account and team');
      const records=managementRecords(await this.engine.records(),scope,teamId);
      if(!records.some(record=>record.folder.account_group_id===groupId)){
        if(group.deleted){this.error=undefined;return {id:group.id,name:group.name};}
        throw Error('Remove this project on its original source computer');
      }
      await this.configureNow(scope,records.filter(record=>record.folder.account_group_id!==groupId).map(record=>config(record.folder)),teamId,{folderId:'',registration:false});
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
      // Only the original source defines a project. A follower may join or leave, but
      // a rename, pause or exclude change made there would be replaced by the source.
      if(registry)for(const folder of folders.filter(f=>f.account_group_id)){
        if(intent&&(folder.id!==intent.folderId||intent.registration&&joined?.id===folder.account_group_id))continue;
        const group=registry.groups.find(g=>g.id===folder.account_group_id);
        const source=group?group.source.device_id===scope.deviceId:folder.role==='share';
        if(!source&&(!group||group.name!==folder.name||group.enabled!==folder.enabled||JSON.stringify(group.excludes)!==JSON.stringify(folder.excludes)))
          throw Error('Change this project on its original source computer');
        if(!group&&folder.role!=='share')throw Error('Start an account group from its original folder');
        if(!group)await ensureProjectCredentialFolder(this.storage.userDataPath,folder.account_group_id!);
      }
      for(const batch of batches)await this.engine.configure(batch.scope,batch.folders);
      if(!registry)return;
      const kept=new Set(folders.map(f=>f.account_group_id).filter((id):id is string=>Boolean(id)));
      const left=before.filter(r=>r.folder.account_group_id&&r.folder.role!=='share'&&!kept.has(r.folder.account_group_id)).map(r=>r.folder.account_group_id!);
      // Records the follow choices and the source change (tombstones included), then wakes followers.
      await this.withCatalogState(async()=>{
        const owner=await currentModelOwner(this.storage),state=await this.catalogState(owner.ownerId);
        const unfollowed=[...new Set([...state.unfollowed.filter(id=>!kept.has(id)),...left])].slice(-1024);
        if(JSON.stringify(unfollowed)!==JSON.stringify(state.unfollowed)){state.unfollowed=unfollowed;await this.saveCatalogState(owner.ownerId,state);}
        await this.ownGroupsNow();
      });
      await this.announceChange();
      this.error=undefined;
  }
  /** Ordinary filesystem copies/links are the drive's registration operation. */
  private async discoverDrive(scope:FolderSyncScope,registry:Registry) {
    const drive=this.drive!;
    const {unfollowed}=await this.catalogState(scope.ownerId);
    const unfollowedGroups=new Set(unfollowed);
    const entries=await Promise.all((await drive.entries(scope.ownerId)).map(async entry=>({...entry,knownGroup:await drive.groupAt(scope.ownerId,entry.path)})));
    // Apply retained-inode renames before a fresh folder reuses their old name.
    entries.sort((a,b)=>Number(Boolean(b.knownGroup))-Number(Boolean(a.knownGroup)));
    for(const entry of entries) {
     // One drive folder that cannot be registered (a leftover copy of a project another
     // record already owns here, a name two projects share) must not stop every other
     // project from reconciling and make the picker report projects as unavailable.
     try {
      // Discovery must honor an explicit unfollow for a retained folder.
      if(entry.knownGroup&&unfollowedGroups.has(entry.knownGroup))continue;
      const name=projectFolderName(await drive.discoveredName(scope.ownerId,entry.knownGroup,entry));
      const records=managementRecords(await this.engine.records(),scope);
      const knownGroup=entry.knownGroup;
      let existing=knownGroup ? records.find(record=>record.folder.account_group_id===knownGroup) : undefined;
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
      // A retained folder is evidence of an earlier binding, not a new copy.
      // Its source must still advertise the group before discovery can join it.
      const retained=knownGroup ? registry.groups.find(group=>group.id===knownGroup) : undefined;
      if(knownGroup&&(!retained||retained.team_id||retained.deleted||!retained.enabled||retained.source.device_id===scope.deviceId))continue;
      const matching=retained?[retained]:registry.groups.filter(group=>!group.deleted&&!group.team_id&&projectFolderName(group.name).toLowerCase()===name.toLowerCase());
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
     } catch(error) {
      if(!skippedNoted.has(entry.path)){skippedNoted.add(entry.path);console.warn('[account-folder-sync] drive folder skipped',{folder:basename(entry.path),error:error instanceof Error?error.message:String(error)});}
      registry=await this.snapshot();
     }
    }
  }
  async reconcile(){
    return this.serialize(async()=>{
      const own=await this.localScope();
      const answered=await this.refreshPeers(await this.snapshot(true));
      let registry=await this.snapshot(true);
      if(this.drive) {
        await this.discoverDrive(own,registry);
        registry=await this.snapshot(true);
      }
      const records=await this.engine.records();
      const {unfollowed}=await this.catalogState(own.ownerId);
      const batches=new Map<string,{scope:FolderSyncScope;folders:Folder[]}>();
      const batchFor=(scope:FolderSyncScope)=>{
        const key=scope.employeeId+'\0'+scope.employeeId;
        let batch=batches.get(key);
        if(!batch){batch={scope,folders:records.filter(r=>r.scope.ownerId===scope.ownerId&&r.employeeId===scope.employeeId&&r.scope.employeeId===scope.employeeId).map(r=>config(r.folder))};batches.set(key,batch);}
        return batch;
      };
      // A source that answered lists every project it still defines, so a followed
      // project missing from its catalog (an expired tombstone) was removed there.
      for(const record of records){
        const id=record.folder.account_group_id,source=record.folder.source?.device_id;
        if(record.scope.ownerId!==own.ownerId||record.folder.role==='share'||!id||!source||!answered.has(source))continue;
        if(registry.groups.some(group=>group.id===id))continue;
        const batch=batchFor(record.scope);batch.folders=batch.folders.filter(folder=>folder.account_group_id!==id);
      }
      // A computer that follows a project from another source cannot also be its source.
      // A leftover replica folder was once registered that way, and the false record keeps
      // advertising this computer as a second host. Keep the follow record, retire the other.
      const retired=new Set<string>();
      for(const record of records){
        const id=record.folder.account_group_id;
        if(record.scope.ownerId!==own.ownerId||record.folder.role!=='share'||!id)continue;
        const followed=records.find(other=>other!==record&&other.scope.ownerId===own.ownerId&&other.folder.account_group_id===id&&
          other.folder.role==='follow'&&other.folder.enabled&&other.folder.source&&other.folder.source.device_id!==own.deviceId);
        const source=followed?.folder.source?.device_id;
        // Only while that other source still lists the project; otherwise this record may be the real one.
        // Only the owner's own replicas can supersede a local source.
        if(!source || !registry.devices.some(peer => peer.device_id === source && peer.owned) ||
          !this.peers.get(source)?.groups.some(group=>group.id===id&&!group.deleted))continue;
        retired.add(record.folder.id);
        const batch=batchFor(record.scope);batch.folders=batch.folders.filter(folder=>folder.id!==record.folder.id);
      }
      for(const group of registry.groups){
        const issuer = registry.devices.find(d=>d.device_id===group.source.device_id&&d.identity_fingerprint===group.source.identity_fingerprint);
        if (!issuer) continue;
        // An earlier registration can leave a second follow record for one project; keep the current one.
        const registered=records.filter(r=>r.scope.ownerId===own.ownerId&&r.folder.account_group_id===group.id&&!retired.has(r.folder.id));
        // A teammate can introduce a new project, but an ID alone never lets
        // that teammate rename, disable or remove another source's project.
        if (!issuer.owned && registered.some(({folder}) =>
          folder.role !== 'follow' || folder.team_id !== group.team_id ||
          folder.source?.device_id !== group.source.device_id ||
          folder.source.identity_fingerprint !== group.source.identity_fingerprint ||
          folder.source.employee_id !== group.source.employee_id ||
          folder.source.folder_id !== group.source.folder_id)) continue;
        const existing=registered.find(r=>r.folder.id===group.id+'.'+own.deviceId)??registered[0];
        if(group.source.device_id===own.deviceId&&!existing)continue; // Never invent a source path.
        if(group.deleted&&!existing)continue;
        const enrolled=!group.team_id||registry.teams.some(team=>team.team_id===group.team_id&&team.device_ids.includes(own.deviceId));
        if(!existing&&(!enrolled||unfollowed.includes(group.id)))continue;
        const batch=batchFor(existing?.scope??own); // The replica retains its own installed employee identity.
        if(group.deleted){batch.folders=batch.folders.filter(folder=>folder.account_group_id!==group.id);continue;}
        const folder:Folder=existing?{...config(existing.folder),name:group.name,enabled:group.enabled&&!group.deleted&&enrolled,excludes:group.excludes,...(group.team_id?{team_id:group.team_id}:{})}:
          {id:group.id+'.'+own.deviceId,name:group.name,role:'follow',enabled:group.enabled&&!group.deleted&&enrolled,excludes:group.excludes,
            source:group.source,account_group_id:group.id,...(group.team_id?{team_id:group.team_id}:{})};
        if(folder.role==='follow')batch.folders=batch.folders.filter(f=>f.id===folder.id||f.role!=='follow'||f.account_group_id!==group.id||f.team_id!==folder.team_id);
        const i=batch.folders.findIndex(f=>f.id===folder.id);if(i<0)batch.folders.push(folder);else batch.folders[i]=folder;
      }
      let failure:unknown;
      for(const batch of batches.values()){
        // A follow record opens its source's share; a replica folder that is gone is not kept on it.
        for(const folder of batch.folders)if(folder.role==='follow'&&folder.path&&await lstat(folder.path).then(()=>false,error=>error.code==='ENOENT'))delete folder.path;
        const prior=records.filter(r=>r.scope.ownerId===batch.scope.ownerId&&r.employeeId===batch.scope.employeeId&&r.scope.employeeId===batch.scope.employeeId).map(r=>config(r.folder));
        // A record left on disk by an earlier registration can name another source for the
        // same id. configure refuses that id; skip the one project so the rest still apply.
        const admitted:Folder[]=[];
        for(const folder of batch.folders){
          const saved=prior.some(known=>known.id===folder.id)?null:
            await readFile(this.engine.locations(batch.scope.employeeId,folder.id).config,'utf8').then(text=>JSON.parse(text) as {folder?:Folder},()=>null);
          if(saved?.folder&&(saved.folder.role!==folder.role||JSON.stringify(saved.folder.source)!==JSON.stringify(folder.source))){
            if(!skippedNoted.has(folder.id)){skippedNoted.add(folder.id);console.warn('[account-folder-sync] project skipped: a leftover record names another source',{project:folder.account_group_id});}
            continue;
          }
          admitted.push(folder);
        }
        batch.folders=admitted;
        // One employee's rejected configuration must not hold back the others.
        if(JSON.stringify(prior)!==JSON.stringify(batch.folders))await this.engine.configure(batch.scope,batch.folders).catch(error=>{failure??=error;});
      }
      if(failure)throw failure;
      this.error=undefined;
    }).catch(error => {
      const message = error instanceof Error ? error.message : 'Account folder synchronization unavailable';
      if (!signInRequired(error) || this.error !== message)
        console.warn('[account-folder-sync] reconcile failed', { error: message });
      this.error = message;
      throw error;
    });
  }
  async admission(groupId: string, verification?: ProjectSourceVerification) {
    const scope=await this.localScope();
    const findRecord=async()=>(await this.engine.records()).find(r=>r.scope.ownerId===scope.ownerId&&
      r.scope.deviceId===scope.deviceId&&r.folder.account_group_id===groupId&&r.folder.enabled);
    let record=await findRecord();
    if(!record)throw Error('Project is not shared with this computer');
    verification?.checkRecord?.(record);
    let registry=await this.snapshot();
    let group=registry.groups.find(g=>g.id===groupId);
    // Opening a saved share can race the first catalog refresh after sign-in.
    // Ask only that share's registered source before reporting it unavailable.
    if ((!group || verification?.foreground) && record.folder.role === 'follow' && record.folder.source) {
      const source = record.folder.source;
      if (!registry.devices.some(peer => peer.device_id === source.device_id &&
          peer.identity_fingerprint === source.identity_fingerprint))
        throw Error('Project source is no longer enrolled with its original identity.');
      const answered = await this.refreshPeers(registry, source.device_id, verification);
      if (verification?.foreground && !answered.has(source.device_id))
        throw Error('The project source did not confirm this computer. Check the source and try again.');
      const current=await this.localScope();
      if(current.ownerId!==scope.ownerId||current.deviceId!==scope.deviceId||current.employeeId!==scope.employeeId)
        throw Error('Project account changed');
      registry=await this.snapshot();
      group=registry.groups.find(g=>g.id===groupId);
      record=await findRecord();
      if (record) verification?.checkRecord?.(record);
      // Different computers can retain the same project ID. A refreshed
      // catalog must still refer to the exact share that asked for pairing.
      const matches = (candidate?: Folder['source']) => candidate?.device_id === source.device_id &&
        candidate.identity_fingerprint === source.identity_fingerprint &&
        candidate.employee_id === source.employee_id && candidate.folder_id === source.folder_id;
      if (record?.folder.role !== 'follow' || !matches(record.folder.source) ||
          group && (!matches(group.source) || group.team_id !== record.folder.team_id))
        throw Error('Project source changed. Reopen the project.');
    }
    if(!record||!group?.enabled||group.deleted)throw Error('Project is unavailable from its registered source');
    if(group.team_id&&!registry.teams.some(team=>team.team_id===group.team_id&&team.device_ids.includes(scope.deviceId)))throw Error('Computer is not enrolled in the project team');
    return {registry,record};
  }
  private syncProviderCatalogs(emptyLeases: Map<string, number>) {
    return currentModelOwner(this.storage)
      .then(owner => userModelConnections(this.storage, owner.email))
      .then(service => service.syncPeerCatalogs(emptyLeases));
  }
  start() {
    if (this.stopSync) return;
    let stopped = false;
    let scope: string | undefined;
    let foldersRevision: number | undefined;
    let devicesRevision: number | undefined;
    let providersRevision: number | undefined;
    let emptyProviderLeases = new Map<string, number>();
    let discoveryTimer: ReturnType<typeof setTimeout> | undefined;
    let convergenceTimer: ReturnType<typeof setTimeout> | undefined;
    let fallback: ReturnType<typeof setInterval> | undefined;
    let grantRenewal: ReturnType<typeof setInterval> | undefined;
    let driveWatch: FSWatcher | undefined;
    const refreshTimers = new Set<ReturnType<typeof setTimeout>>();
    const coalesce = (refresh: () => Promise<unknown>) => {
      let running = false;
      let pending = false;
      let failures = 0;
      let scheduled: ReturnType<typeof setTimeout> | undefined;
      const defer = (delay: number) => {
        if (stopped || scheduled) return;
        scheduled = setTimeout(() => {
          refreshTimers.delete(scheduled!);
          scheduled = undefined;
          request();
        }, delay);
        refreshTimers.add(scheduled);
        scheduled.unref();
      };
      const request = () => {
        if (stopped) return;
        if (scheduled) { clearTimeout(scheduled); refreshTimers.delete(scheduled); scheduled = undefined; }
        pending = true;
        if (running) return;
        running = true;
        void (async () => {
          while (pending && !stopped) {
            pending = false;
            try { await refresh(); failures = 0; }
            catch (error) {
              if (stopped) break;
              // A signed-out account cannot refresh. Resume on a scope notice
              // or the normal fallback, without a second short retry timer.
              if (signInRequired(error)) {
                failures = 0;
                foldersRevision = undefined;
                providersRevision = undefined;
                clearInterval(grantRenewal);
                grantRenewal = undefined;
                startFallback();
                if (pending) continue;
                break;
              }
              failures = Math.min(failures + 1, 5);
              // A revision invalidates a read; it does not acknowledge a failed read.
              defer(Math.min(ACCOUNT_FALLBACK_MS, RETRY_BASE_MS * 2 ** (failures - 1)) + Math.floor(Math.random() * 5_000));
              break;
            }
          }
          running = false;
        })();
      };
      // Stream rotation sends the same ready frame to the entire fleet. Keep
      // one repair read for missed peers, spread across a minute. An active
      // read or retry already covers it. New revisions still run immediately.
      const reconnect = () => {
        if (!running) defer(5_000 + Math.floor(Math.random() * 60_000));
      };
      return { request, reconnect };
    };
    const { request: refreshFolders, reconnect: recheckFolders } = coalesce(() => this.reconcile());
    const { request: refreshProviders, reconnect: recheckProviders } =
      coalesce(() => this.syncProviderCatalogs(emptyProviderLeases));
    const startFallback = () => {
      if (fallback) return;
      fallback = setInterval(() => {
        if (foldersRevision === undefined) refreshFolders();
        if (providersRevision === undefined) refreshProviders();
      }, ACCOUNT_FALLBACK_MS + Math.floor(Math.random() * 20_000));
      fallback.unref();
    };
    const unsubscribe = followAccountRevisions(this.storage, notice => {
      if (stopped) return;
      if (scope !== notice.scope) {
        foldersRevision = undefined;
        devicesRevision = undefined;
        providersRevision = undefined;
        emptyProviderLeases = new Map();
        clearTimeout(convergenceTimer);
        clearInterval(grantRenewal);
        grantRenewal = undefined;
        startFallback();
        this.invalidateSnapshot();
        refreshFolders();
        if (scope !== undefined) refreshProviders();
        scope = notice.scope;
      }
      if (notice.revision?.topic === 'devices') {
        if (devicesRevision !== notice.revision.revision) {
          refreshFolders();
          if (devicesRevision !== undefined) {
            emptyProviderLeases = new Map();
            refreshProviders();
          }
        }
        devicesRevision = notice.revision.revision;
      }
      if (notice.revision?.topic === 'folders') {
        if (foldersRevision !== notice.revision.revision) {
          foldersRevision = notice.revision.revision;
          refreshFolders();
          clearTimeout(convergenceTimer);
          convergenceTimer = setTimeout(() => {
            convergenceTimer = undefined;
            refreshFolders();
          }, 65_000 + Math.random() * 5_000);
          convergenceTimer.unref();
        } else if (notice.revision.phase === 'ready' && !convergenceTimer) {
          recheckFolders();
        }
      }
      if (notice.revision?.topic === 'providers') {
        if (providersRevision !== notice.revision.revision) {
          emptyProviderLeases = new Map();
          providersRevision = notice.revision.revision;
          refreshProviders();
        } else if (notice.revision.phase === 'ready') {
          recheckProviders();
        }
        if (!grantRenewal) {
          grantRenewal = setInterval(refreshProviders, 5 * 60_000 + Math.floor(Math.random() * 20_000));
          grantRenewal.unref();
        }
      }
      if (foldersRevision !== undefined && providersRevision !== undefined) {
        clearInterval(fallback);
        fallback = undefined;
      }
    });
    this.stopSync = () => {
      stopped = true;
      unsubscribe();
      for (const timer of refreshTimers) clearTimeout(timer);
      refreshTimers.clear();
      clearInterval(fallback);
      clearInterval(grantRenewal);
      clearTimeout(discoveryTimer);
      clearTimeout(convergenceTimer);
      driveWatch?.close();
    };
    startFallback();
    refreshFolders();
    refreshProviders();
    const drive = this.drive;
    if (drive) void drive.entries('').then(() => {
      if (stopped) return;
      const watcher = watch(drive.root, { persistent: false }, () => {
        clearTimeout(discoveryTimer);
        discoveryTimer = setTimeout(refreshFolders, 500);
        discoveryTimer.unref();
      });
      driveWatch = watcher;
      watcher.on('error', () => { watcher.close(); if (driveWatch === watcher) driveWatch = undefined; });
    }).catch(() => undefined);
  }

  stop() {
    this.stopSync?.();
    this.stopSync = undefined;
  }
}
