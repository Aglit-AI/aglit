import * as Application from 'expo-application';
import * as FileSystem from 'expo-file-system/legacy';
import { NativeModules } from 'react-native';
import { MOBILE_PINNED_APP_ORIGIN } from '../config/mobileAppIdentity';

const gateKeys = ['issuerMatches','hasSession','needsNativeLogin','bootstrapReady','restoring','userPresent','rosterLoaded','rosterError','rosterOwnerMatches','deviceLocalScope','verifiedOwner','activeDeviceLocal'] as const;
type Gates = Record<typeof gateKeys[number], boolean>;
type Selection = {phase:'received'|'guest-link'|'linked'|'selected'|'failed';deviceLocalScope:boolean;owned:boolean;verifiedOwner:boolean};
type ProjectCatalog = {phase:string;count:number;phases:Record<string,number>;linuxActive?:boolean;hasSyncedStorage?:boolean;deviceLocalOrigin?:boolean;providerNamespaceEqualsOwner?:boolean;indexCount?:number;completeCount?:number;at:number};
type SyncStoragePhase = 'started'|'complete'|'failed';
type SyncStorageCounts = Record<SyncStoragePhase,number>;
type SyncStorageDiagnostics = {total:SyncStorageCounts;operations:Record<string,SyncStorageCounts>;lastOperation:string;lastPhase:SyncStoragePhase;at:number};
type SyncCapabilities = {modulePresent:boolean;replaceFunctionPresent:boolean;storageSyncedFilesPresent:boolean;computerRefPresent:boolean};
type FilesListing = {stage:'started'|'complete'|'failed';pathClass:'home'|'root'|'drive'|'other';storageSyncedFilesPresent:boolean;resultDriveIncluded?:boolean;count:number;phases:Record<string,number>;at:number};
type FilesConsumer = {stage:'started'|'complete'|'discarded'|'failed'|'rendered';pathClass:'home'|'root'|'drive'|'other';count:number;driveIncluded:boolean;at:number};
type SyncReadKind='block'|'state'|'source'|'other';
type SyncReadRoute='snapshot'|'legacy';
const latest: {syncReads?:{implementation:string;calls:number;failed:number;elapsedMs:number;maxMs:number;kinds:Record<string,number>;routes:Record<string,number>;at:number};memoryRetrieval?:Record<string,unknown>;filesConsumer?:FilesConsumer;filesListing?:FilesListing;memoryPublication?:Record<string,unknown>;syncCapabilities?:(SyncCapabilities & {count:number;at:number});syncStorage?:SyncStorageDiagnostics;memoryObservation?:{stage:string;available:boolean;count:number;at:number};memoryStatus?:Record<string,unknown>;providerFailure?: {method:string;code:number|null;reason:string;count:number;at:number};projectCatalog?: ProjectCatalog;gates?: Gates; selection?: Selection & {at:number}; operations?: Record<string,{status:number;count:number;error:string;at:number}>; peerInventory?: Record<string,{success:number;failed:number;status:number;code:string;folders?:number;registered?:number;at:number}>; turn?: {run:number;phase:string;elapsedMs:number;phaseMs:number;at:number}; startup?: {stage:string;ms:number;stages:Record<string,number>;at:number}; bridge?: Record<string,boolean>; sync?: {phase:string;at:number}} = {};
let pending = Promise.resolve();
function persist() {
  if (Application.applicationId !== 'ai.aglit.mobile.dev' || !FileSystem.cacheDirectory) return;
  // Never retain a source URL: it can contain private launch parameters.
  let sourceKind = 'unavailable';
  try {
    const source = NativeModules.SourceCode;
    const uri = source?.getConstants?.()?.scriptURL ?? source?.scriptURL;
    if (typeof uri === 'string') sourceKind = uri.includes('.app/') && uri.endsWith('/main.jsbundle') ? 'embedded-app'
      : uri.includes('/AglitDevelopmentBundles/') ? 'validated-development-cache'
      : /^https?:/.test(uri) ? 'network' : uri.startsWith('file:') ? 'other-local' : 'other';
  } catch { /* A missing optional module is represented by the closed enum. */ }
  const snapshot = {version:1,code:'native-computer-account-gates-v1',at:Date.now(),sourceKind,
    pinnedDev:MOBILE_PINNED_APP_ORIGIN === 'https://dev.aglit.ai',
    nativeDevMarkerPresent:typeof NativeModules.PushNotificationEnvironmentModule?.privateDevEnvironmentRegistration === 'string',...latest};
  const root = FileSystem.cacheDirectory + 'aglit-dev-diagnostics/';
  pending = pending.catch(() => {}).then(async () => {
    await FileSystem.makeDirectoryAsync(root,{intermediates:true});
    await FileSystem.writeAsStringAsync(root+'native-computer-account-v1.json',JSON.stringify(snapshot));
  }).catch(() => {});
}
/** Private Dev-only troubleshooting: closed booleans, never identities or auth material. */
export function recordNativeComputerGates(value: Gates) {
  if (Object.keys(value).length !== gateKeys.length || gateKeys.some(key => typeof value[key] !== 'boolean')) return;
  if(!value.verifiedOwner||value.deviceLocalScope){delete latest.memoryStatus;delete latest.memoryPublication;}
  latest.gates = {...value}; persist();
}
export function recordNativeComputerSelection(value: Selection) {
  if (!['received','guest-link','linked','selected','failed'].includes(value.phase) ||
      [value.deviceLocalScope,value.owned,value.verifiedOwner].some(item => typeof item !== 'boolean')) return;
  latest.selection = {phase:value.phase,deviceLocalScope:value.deviceLocalScope,owned:value.owned,verifiedOwner:value.verifiedOwner,at:Date.now()}; persist();
}

const observedOperations = new Set([
  'executeAgentTool','getAgentFolderSync','exchangeFolderSync','listAgents','getAgent','getAgentChatConfig','getOnDeviceComputer',
  'getRemoteDesktopWebRtcEvents', 'setRemoteDesktopWebRtcOffer',
]);
export function recordNativeComputerOperation(event: {operationId:string;status:number;error?:string}) {
  if (Application.applicationId !== 'ai.aglit.mobile.dev' || !observedOperations.has(event.operationId) || !Number.isInteger(event.status) || event.status < 0 || event.status > 599) return;
  const error = !event.error ? 'none' : /verification|pairing|fingerprint|session key/i.test(event.error) ? 'verification'
    : /account|sign in|owner/i.test(event.error) ? 'account' : /unsupported|unavailable/i.test(event.error) ? 'unavailable'
    : /invalid|schema|denied/i.test(event.error) ? 'invalid' : 'other';
  const previous = latest.operations?.[event.operationId];
  (latest.operations ??= {})[event.operationId] = {status:event.status,count:Math.min(10000,(previous?.count ?? 0)+1),error,at:Date.now()}; persist();
}
export function recordNativeComputerBridge(value: {authorized:boolean;active:boolean;foreground:boolean;connected:boolean;syncAvailable:boolean}) {
  latest.bridge = {...value}; persist();
}
export function recordNativeComputerSync(phase: 'binding-ready'|'binding-failed'|'discovery-started'|'discovery-empty'|'discovery-found'|'source-failed') {
  latest.sync = {phase,at:Date.now()}; persist();
}

/** Fixed stages and error identifiers only; never keep peer identities or response bodies. */
export function recordNativePeerInventory(stage:'session'|'agents'|'folders'|'bindings', error?:unknown, inventory?:{folders:number;registered:number}) {
  if (Application.applicationId !== 'ai.aglit.mobile.dev') return;
  const failure = error && typeof error === 'object' ? error as {message?:unknown;status?:unknown} : {};
  const message = typeof failure.message === 'string' ? failure.message : '';
  const known:Record<string,string> = {'Verified project source unavailable':'source_unavailable','Original project source unavailable':'employee_unavailable','Verified project inventory unavailable':'inventory_invalid','Project source identity changed':'source_identity_changed','Project synchronization account changed':'account_changed','Device pairing required':'pairing_required','undefined is not a function':'unsupported_function','verified_device_session_required':'verified_session_required','native_asset_scope_changed':'scope_changed','native_device_read_timed_out':'request_timeout','native_device_read_transport_failed':'transport_failed','authenticated_asset_required':'content_type_invalid','authenticated_device_response_required':'response_invalid','invalid_device_request':'request_invalid'};
  const code = error === undefined ? 'ok' : /^native_asset_read_failed_[1-5][0-9]{2}$/.test(message) ? message
    : Object.prototype.hasOwnProperty.call(known,message) ? known[message] : 'other';
  const previous = latest.peerInventory?.[stage];
  (latest.peerInventory ??= {})[stage] = {success:Math.min(10000,(previous?.success ?? 0)+(error === undefined ? 1 : 0)),failed:Math.min(10000,(previous?.failed ?? 0)+(error === undefined ? 0 : 1)),status:typeof failure.status === 'number' && Number.isInteger(failure.status) && failure.status >= 100 && failure.status <= 599 ? failure.status : 0,code,at:Date.now(),...(inventory ? {folders:Math.min(128,inventory.folders),registered:Math.min(128,inventory.registered)} : {})};
  persist();
}

/** Closed local timing only: no account, thread, prompt, tool result or credential. */
export function recordNativeTurnTiming(value: {run:number;phase:string;elapsedMs:number;phaseMs:number}) {
  if (!['accepted','message_saved','runtime_ready','account_ready','thread_ready','turn_started','first_response','provider_complete','provider_error','complete','stopped','error'].includes(value.phase) ||
      [value.run,value.elapsedMs,value.phaseMs].some(item=>!Number.isSafeInteger(item)||item<0)) return;
  latest.turn = {...value,at:Date.now()}; persist();
}

const startupStageNames = ['computer', 'sessions', 'tasks', 'previews'];
/** Employee-open stage durations only (fixed names and milliseconds). */
export function recordNativeStartupTiming(value: {stage:string;ms:number;stages:Record<string,number>}) {
  if (value.stage !== 'local-host-ready' || !Number.isSafeInteger(value.ms) || value.ms < 0 ||
      Object.entries(value.stages).some(([name, ms]) => !startupStageNames.includes(name) || !Number.isSafeInteger(ms) || ms < 0)) return;
  latest.startup = {stage:value.stage,ms:value.ms,stages:{...value.stages},at:Date.now()}; persist();
}

/** Fixed catalog stages/counts only; never record a computer, profile or path. */
export function recordNativeProjectCatalog(phase:'runtime'|'opened'|'root_missing'|'index_missing'|'index_loaded'|'complete', value: {
  linuxActive?:boolean;hasSyncedStorage?:boolean;deviceLocalOrigin?:boolean;providerNamespaceEqualsOwner?:boolean;indexCount?:number;completeCount?:number;
} = {}) {
  if (Application.applicationId !== 'ai.aglit.mobile.dev' || !['runtime','opened','root_missing','index_missing','index_loaded','complete'].includes(phase)) return;
  const booleans = ['linuxActive','hasSyncedStorage','deviceLocalOrigin','providerNamespaceEqualsOwner'];
  if (Object.entries(value).some(([key,item]) => booleans.includes(key) ? typeof item !== 'boolean' : !['indexCount','completeCount'].includes(key) || typeof item !== 'number' || !Number.isSafeInteger(item) || item < 0 || item > 256)) return;
  const previous = latest.projectCatalog, phases = {...previous?.phases};
  phases[phase] = Math.min(10000,(phases[phase] ?? 0)+1);
  latest.projectCatalog = {...previous,...value,phase,count:Math.min(10000,(previous?.count ?? 0)+1),phases,at:Date.now()};
  persist();
}

/** Keep only closed RPC failure categories; native error text stays transient. */
export function recordNativeProviderFailure(method:string, error:unknown) {
  if (Application.applicationId !== 'ai.aglit.mobile.dev' || !['account/read','model/list','thread/start','thread/resume','turn/start'].includes(method)) return;
  const failure = error && typeof error === 'object' ? error as {message?:unknown;code?:unknown} : {};
  const message = typeof failure.message === 'string' ? failure.message : '';
  const code = typeof failure.code === 'number' && Number.isSafeInteger(failure.code) ? failure.code : null;
  const reason = /no rollout found/i.test(message) ? 'no_rollout'
    : /list.?turns.*(?:unsupported|not supported|unavailable)|(?:unsupported|not supported).*list.?turns/i.test(message) ? 'list_turns_unsupported'
    : code === -32602 ? 'invalid_params' : /account changed/i.test(message) ? 'account_changed' : 'other';
  latest.providerFailure = {method,code,reason,count:Math.min(10000,(latest.providerFailure?.count ?? 0)+1),at:Date.now()};
  persist();
}

/** Validate and retain only the signed native observer's closed aggregate schema. */
export function recordNativeMemoryStatus(value:unknown):boolean {
  if(Application.applicationId!=='ai.aglit.mobile.dev')return false;
  const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
  const exact=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).sort().join(',')===[...keys].sort().join(',');
  const count=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
  const optionalCount=(v:unknown)=>v===null||count(v);
  if(!record(value)||!exact(value,['version','capturedAtUnixMs','durationMs','scopeStable','policy','databases','runtimeConfigObserved','runtimeQuotaObserved'])||
    value.version!==1||!count(value.capturedAtUnixMs)||!count(value.durationMs)||Number(value.durationMs)>10000||value.scopeStable!==true||
    value.runtimeConfigObserved!==false||value.runtimeQuotaObserved!==false||!record(value.policy)||
    !exact(value.policy,['basis','minIdleHours','maxAgeDays','maxPerStartup','minQuotaRemainingPercent'])||
    value.policy.basis!=='pinnedDefaults'||value.policy.minIdleHours!==6||value.policy.maxAgeDays!==10||value.policy.maxPerStartup!==2||value.policy.minQuotaRemainingPercent!==25||
    !record(value.databases)||!exact(value.databases,['state','v1','v2']))return false;
  for(const [kind,db] of Object.entries(value.databases)){
    if(!record(db)||!['ok','missing','busy','unsupported_schema','corrupt','unavailable'].includes(String(db.status)))return false;
    if(db.canonicalPathChanged!==undefined&&typeof db.canonicalPathChanged!=='boolean')return false;
    const canonicalKeys=db.canonicalPathChanged===undefined?[]:['canonicalPathChanged'];
    if(db.status!=='ok'){
      const extendedKeys=db.sqliteExtendedCode===undefined&&db.sqliteSystemError===undefined?[]:['sqliteExtendedCode','sqliteSystemError'];
      if(extendedKeys.length&&(!count(db.sqliteExtendedCode)||Number(db.sqliteExtendedCode)>65535||
        !count(db.sqliteSystemError)||Number(db.sqliteSystemError)>65535))return false;
      if(!exact(db,['status',...canonicalKeys])&&(!exact(db,['status','step','sqliteCode',...extendedKeys,...canonicalKeys])||
        !['busy','corrupt','unavailable'].includes(String(db.status))||
        !['open','disable_extensions','query_only','trusted_schema','begin','read','rollback'].includes(String(db.step))||
        !count(db.sqliteCode)||Number(db.sqliteCode)>255))return false;
      continue;
    }
    if(db.userVersion!==0)return false;
    if(kind==='state'){
      if(!exact(db,['status','userVersion','sourceModes','ageCounts','staticCandidatesBeforeActiveRootAndJobChecks',...canonicalKeys])||
        !Array.isArray(db.sourceModes)||db.sourceModes.length>28||!record(db.ageCounts)||
        !exact(db.ageCounts,['total','nonArchived','archived','underOneHour','oneToSixHours','sixHoursToTenDays','overTenDays','future'])||
        !Object.values(db.ageCounts).every(count)||!count(db.staticCandidatesBeforeActiveRootAndJobChecks))return false;
      if(db.sourceModes.some(row=>!record(row)||!exact(row,['source','mode','count'])||
        !['cli','vscode','atlas','chatgpt','aglit_native_conversation','aglit_mobile','other'].includes(String(row.source))||
        !['enabled','disabled','polluted','other'].includes(String(row.mode))||!count(row.count)))return false;
    }else{
      if(!exact(db,['status','userVersion','stage1Count','selectedCount','maxSourceWatermark','jobGroups','consolidatedThreadCount',...canonicalKeys])||
        !count(db.stage1Count)||!count(db.selectedCount)||!optionalCount(db.maxSourceWatermark)||!optionalCount(db.consolidatedThreadCount)||
        !Array.isArray(db.jobGroups)||db.jobGroups.length>10)return false;
      if(db.jobGroups.some(row=>!record(row)||!exact(row,['kind','status','count','maxLeaseUntil','maxRetryAt','maxLastSuccessWatermark'])||
        !['memory_stage1','memory_consolidate_global'].includes(String(row.kind))||!['pending','running','done','error','other'].includes(String(row.status))||
        !count(row.count)||![row.maxLeaseUntil,row.maxRetryAt,row.maxLastSuccessWatermark].every(optionalCount)))return false;
    }
  }
  latest.memoryStatus=value;persist();return true;
}

/** Native admin observation readiness only, never exception text or identity. */
export function recordNativeMemoryObservation(stage:'missing_module'|'skipped_binding'|'owner_guard_denied'|'native_read_unavailable'|'native_read_busy'|'projection_rejected'|'complete') {
  if(Application.applicationId!=='ai.aglit.mobile.dev'||!['missing_module','skipped_binding','owner_guard_denied','native_read_unavailable','native_read_busy','projection_rejected','complete'].includes(stage))return;
  if(!['complete','native_read_busy'].includes(stage))delete latest.memoryStatus;
  latest.memoryObservation={stage,available:stage!=='missing_module',count:Math.min(10000,(latest.memoryObservation?.count ?? 0)+1),at:Date.now()};
  persist();
}

let syncStoragePersistTimer:ReturnType<typeof setTimeout>|undefined;
/** Fixed storage operation counters only; never accepts a path, error or bytes. */
export function recordNativeSyncStorage(operation:'stat'|'list'|'mkdir'|'read'|'create'|'write'|'unlink'|'rename'|'free'|'replace', phase:SyncStoragePhase) {
  if(Application.applicationId!=='ai.aglit.mobile.dev'||
    !['stat','list','mkdir','read','create','write','unlink','rename','free','replace'].includes(operation)||
    !['started','complete','failed'].includes(phase))return;
  const value=latest.syncStorage??={total:{started:0,complete:0,failed:0},operations:{},lastOperation:operation,lastPhase:phase,at:Date.now()};
  value.total[phase]=Math.min(10000,value.total[phase]+1);
  const counts=value.operations[operation]??={started:0,complete:0,failed:0};
  counts[phase]=Math.min(10000,counts[phase]+1);
  value.lastOperation=operation;value.lastPhase=phase;value.at=Date.now();
  // File scans can produce many events; retain counters without queuing one disk write per event.
  if(!syncStoragePersistTimer)syncStoragePersistTimer=setTimeout(()=>{syncStoragePersistTimer=undefined;persist();},250);
}

/** Fixed bounded-read timings only; no paths, names, identities or bytes. */
export function recordNativeSyncRead(kind:SyncReadKind,route:SyncReadRoute,elapsedMs:number,failed:boolean) {
  if(Application.applicationId!=='ai.aglit.mobile.dev'||!['block','state','source','other'].includes(kind)||
    !['snapshot','legacy'].includes(route)||!Number.isSafeInteger(elapsedMs)||elapsedMs<0||elapsedMs>120000)return;
  const value=latest.syncReads??={implementation:'bounded-readonly-v1',calls:0,failed:0,elapsedMs:0,maxMs:0,kinds:{},routes:{},at:Date.now()};
  value.calls=Math.min(1000000,value.calls+1);value.failed=Math.min(1000000,value.failed+(failed?1:0));
  value.elapsedMs=Math.min(Number.MAX_SAFE_INTEGER,value.elapsedMs+elapsedMs);value.maxMs=Math.max(value.maxMs,elapsedMs);
  value.kinds[kind]=Math.min(1000000,(value.kinds[kind]??0)+1);value.routes[route]=Math.min(1000000,(value.routes[route]??0)+1);value.at=Date.now();
  if(!syncStoragePersistTimer)syncStoragePersistTimer=setTimeout(()=>{syncStoragePersistTimer=undefined;persist();},250);
}

/** Actual RN module availability and constructed storage only, without identities. */
export function recordNativeSyncCapabilities(value:SyncCapabilities) {
  if(Application.applicationId!=='ai.aglit.mobile.dev'||
    Object.keys(value).sort().join(',')!=='computerRefPresent,modulePresent,replaceFunctionPresent,storageSyncedFilesPresent'||
    Object.values(value).some(item=>typeof item!=='boolean'))return;
  latest.syncCapabilities={...value,count:Math.min(10000,(latest.syncCapabilities?.count??0)+1),at:Date.now()};persist();
}

/** Exact bounded publisher state only; source identities and memory text are never accepted. */
export function recordNativeMemoryPublication(value:unknown) {
  if(Application.applicationId!=='ai.aglit.mobile.dev'||!value||typeof value!=='object'||Array.isArray(value))return;
  const record=value as Record<string,unknown>;
  const counters=['rosterCount','ownedPeerCount','authorizedPeerCount','headsAttempted','headsSucceeded','headsFailed','publishAttempted','publishSucceeded','publishFailed','publishSkipped','snapshotDocuments','snapshotBytes'];
  const keys=['version','stage','failure','requestFailure','enabled','textEncoderAvailable',...counters,'lastHttpStatus','at'];
  const count=(v:unknown,max:number)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=max;
  if(Object.keys(record).sort().join(',')!==keys.sort().join(',')||record.version!==1||
    !['binding','disabled','heads','snapshot','validate','publish','complete','failed'].includes(String(record.stage))||
    !['none','binding','session','transport','head_shape','snapshot','document_shape','byte_count','publish','aborted','other'].includes(String(record.failure))||
    !['none','scope_changed','invalid_target','session','http','fetch','response','aborted','other'].includes(String(record.requestFailure))||
    !['unknown','enabled','disabled'].includes(String(record.enabled))||typeof record.textEncoderAvailable!=='boolean'||
    counters.some(key=>!count(record[key],key==='snapshotBytes'?2*1024*1024:key==='snapshotDocuments'?256:['rosterCount','ownedPeerCount','authorizedPeerCount'].includes(key)?64:10000))||
    !count(record.at,Number.MAX_SAFE_INTEGER)||record.lastHttpStatus!==null&&
      !(typeof record.lastHttpStatus==='number'&&Number.isInteger(record.lastHttpStatus)&&record.lastHttpStatus>=100&&record.lastHttpStatus<=599))return;
  latest.memoryPublication={...record};persist();
}

/** Observe the actual Files actor without accepting a path or workspace contents. */
export function recordNativeFilesListing(stage:FilesListing['stage'],value:Pick<FilesListing,'pathClass'|'storageSyncedFilesPresent'|'resultDriveIncluded'>) {
  if(Application.applicationId!=='ai.aglit.mobile.dev'||!['started','complete','failed'].includes(stage)||
    !['home','root','drive','other'].includes(value.pathClass)||typeof value.storageSyncedFilesPresent!=='boolean'||
    value.resultDriveIncluded!==undefined&&typeof value.resultDriveIncluded!=='boolean'||
    Object.keys(value).some(key=>!['pathClass','storageSyncedFilesPresent','resultDriveIncluded'].includes(key)))return;
  const previous=latest.filesListing,phases={...previous?.phases};phases[stage]=Math.min(10000,(phases[stage]??0)+1);
  latest.filesListing={stage,pathClass:value.pathClass,storageSyncedFilesPresent:value.storageSyncedFilesPresent,
    ...(value.resultDriveIncluded===undefined?{}:{resultDriveIncluded:value.resultDriveIncluded}),
    count:Math.min(10000,(previous?.count??0)+1),phases,at:Date.now()};persist();
}

let filesConsumerPersistTimer: ReturnType<typeof setTimeout> | undefined;
/** Observe only the actual native Files consumer's closed listing metadata. */
export function recordNativeFilesConsumer(stage: FilesConsumer['stage'], value: Omit<FilesConsumer,'stage'|'at'>) {
  if (Application.applicationId !== 'ai.aglit.mobile.dev' ||
    !['started','complete','discarded','failed','rendered'].includes(stage) ||
    !['home','root','drive','other'].includes(value.pathClass) ||
    !Number.isInteger(value.count) || value.count < 0 || value.count > 100000 ||
    typeof value.driveIncluded !== 'boolean' ||
    Object.keys(value).some(key => !['pathClass','count','driveIncluded'].includes(key))) return;
  latest.filesConsumer = {stage,pathClass:value.pathClass,count:value.count,driveIncluded:value.driveIncluded,at:Date.now()};
  if (filesConsumerPersistTimer === undefined) filesConsumerPersistTimer = setTimeout(() => {
    filesConsumerPersistTimer = undefined; persist();
  }, 200);
}

/** Fixed aggregate retrieval diagnostics only; no peer IDs, queries, keys or documents. */
export function recordNativeMemoryRetrieval(value:unknown):void {
  if(Application.applicationId!=='ai.aglit.mobile.dev'||!value||typeof value!=='object')return;
  const v=value as Record<string,any>,phases:Record<string,unknown>={};
  const failures=['none','owner','session','transport','http','authentication','invalid','aborted','deadline','other'];
  const count=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0&&n<=1000000;
  if(!['settings','native','other'].includes(v.origin)||![true,false,null].includes(v.selectedBackend)||
    !['complete','failed'].includes(v.stage)||!count(v.elapsedMs)||!failures.includes(v.failure)||
    ![true,false,null].includes(v.partial)||!(v.matches===null||count(v.matches))||!v.phases||typeof v.phases!=='object')return;
  for(const name of ['snapshot','session','before-pin','prepare','network','after-pin','authority','final-authority']){
    const row=v.phases[name];if(!row)continue;
    if(!['started','completed','failed','elapsedMs','maxMs'].every(key=>count(row[key]))||!failures.includes(row.lastFailure)||
      !(row.httpStatus===null||Number.isInteger(row.httpStatus)&&row.httpStatus>=100&&row.httpStatus<=599))return;
    phases[name]={started:row.started,completed:row.completed,failed:row.failed,pending:Math.max(0,row.started-row.completed-row.failed),
      elapsedMs:row.elapsedMs,maxMs:row.maxMs,lastFailure:row.lastFailure,httpStatus:row.httpStatus};
  }
  latest.memoryRetrieval={origin:v.origin,selectedBackend:v.selectedBackend,stage:v.stage,elapsedMs:v.elapsedMs,
    failure:v.failure,partial:v.partial,matches:v.matches,phases,at:Date.now()};persist();
}
