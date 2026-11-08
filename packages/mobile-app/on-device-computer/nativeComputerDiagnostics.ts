import * as Application from 'expo-application';
import * as FileSystem from 'expo-file-system/legacy';
import { NativeModules } from 'react-native';
import { MOBILE_PINNED_APP_ORIGIN } from '../config/mobileAppIdentity';

const gateKeys = ['issuerMatches','hasSession','needsNativeLogin','bootstrapReady','restoring','userPresent','rosterLoaded','rosterError','rosterOwnerMatches','deviceLocalScope','verifiedOwner','activeDeviceLocal'] as const;
type Gates = Record<typeof gateKeys[number], boolean>;
type Selection = {phase:'received'|'guest-link'|'linked'|'selected'|'failed';deviceLocalScope:boolean;owned:boolean;verifiedOwner:boolean};
type ProjectCatalog = {phase:string;count:number;phases:Record<string,number>;linuxActive?:boolean;hasSyncedStorage?:boolean;deviceLocalOrigin?:boolean;providerNamespaceEqualsOwner?:boolean;indexCount?:number;completeCount?:number;at:number};
const latest: {providerFailure?: {method:string;code:number|null;reason:string;count:number;at:number};projectCatalog?: ProjectCatalog;gates?: Gates; selection?: Selection & {at:number}; operations?: Record<string,{status:number;count:number;error:string;at:number}>; peerInventory?: Record<string,{success:number;failed:number;status:number;code:string;folders?:number;registered?:number;at:number}>; turn?: {run:number;phase:string;elapsedMs:number;phaseMs:number;at:number}; bridge?: Record<string,boolean>; sync?: {phase:string;at:number}} = {};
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
  latest.gates = {...value}; persist();
}
export function recordNativeComputerSelection(value: Selection) {
  if (!['received','guest-link','linked','selected','failed'].includes(value.phase) ||
      [value.deviceLocalScope,value.owned,value.verifiedOwner].some(item => typeof item !== 'boolean')) return;
  latest.selection = {phase:value.phase,deviceLocalScope:value.deviceLocalScope,owned:value.owned,verifiedOwner:value.verifiedOwner,at:Date.now()}; persist();
}

const observedOperations = new Set(['executeAgentTool','getAgentFolderSync','exchangeFolderSync','listAgents','getAgent','getAgentChatConfig','getOnDeviceComputer']);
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
