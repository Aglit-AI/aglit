import * as Application from 'expo-application';
import * as FileSystem from 'expo-file-system/legacy';
import { NativeModules } from 'react-native';
import { MOBILE_PINNED_APP_ORIGIN } from '../config/mobileAppIdentity';

const gateKeys = ['issuerMatches','hasSession','needsNativeLogin','bootstrapReady','restoring','userPresent','rosterLoaded','rosterError','rosterOwnerMatches','deviceLocalScope','verifiedOwner','activeDeviceLocal'] as const;
type Gates = Record<typeof gateKeys[number], boolean>;
type Selection = {phase:'received'|'guest-link'|'linked'|'selected'|'failed';deviceLocalScope:boolean;owned:boolean;verifiedOwner:boolean};
const latest: {gates?: Gates; selection?: Selection & {at:number}; operations?: Record<string,{status:number;count:number;error:string;at:number}>; bridge?: Record<string,boolean>; sync?: {phase:string;at:number}} = {};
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
