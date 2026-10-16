import type { Request, Response } from 'express';
import { container } from 'tsyringe';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { readCustomerGuestLocalOwner, matchesCustomerGuestLocalConfigurationReceipt } from '../services/user/customer-guest-local-owner';
import { hasValidLocalSdkHttpAuthorization, isAuthenticatedLocalSdkRequest } from '../services/sdk/local-sdk-authorization';
import { assertCanonicalChatScope } from './canonical-chat-scope';
import { resolveKeyBoundEmployeeScope } from '../services/devices/employee-device-scope';
import { managedRuntimeRegistry } from '../services/core/managed-runtime-data';
import { RemoteCameraService } from '../services/core/camera/remote-camera-service';
import { RemoteDesktopWebRtcService } from '../services/core/desktop/remote-desktop-webrtc-service';
import { getLocalSessionDeviceId } from '../services/chat/session-config-utils';

// These operations are explicitly declared localSdk in runtime-api.openapi.yaml.
// Routing values only locate records after the private SDK and OS enrollment checks.
const operations = new Set([
  'startRemoteCamera','uploadRemoteCameraFrame','stopRemoteCamera','listChats','activeChatsStream','providerStreamPublic','getSessionLiveStreams','listAgents','getAgent','initSession','getAgentChatConfig','getChat','stopChat',
  'updateAgentMode','updateVoiceMode','getPendingMessage','queuePendingMessage',
  'sessionEventsStream','getChatViewedUpdate','updateChatViewedUpdate',
  'getSessionProactiveExamplePhrases','listEmployeeStreamDevices',
  'startDesktopLiveStream','stopDesktopLiveStream','createRemoteDesktopWebRtcSession',
  'getRegisteredDeviceWebRtcVideo','getRegisteredDeviceWebRtcFrame',
  'submitRemoteDesktopWebRtcInput','getRemoteDesktopWebRtcClipboard','setRemoteDesktopWebRtcOffer',
  'setRemoteDesktopWebRtcAnswer','addRemoteDesktopWebRtcIceCandidate','getRemoteDesktopWebRtcEvents',
  'getRemoteDesktopWebRtcSession','deleteRemoteDesktopWebRtcSession','getLiveStreamState',
  'getAgentSessionAsset','getSessionAsset',
]);
type Receipt = Readonly<{agentId:string; assertCurrent():Promise<void>; canReadSession(sessionId:string,agentId:string):boolean}>;
const receipts = new WeakMap<object,Receipt>();
export const customerGuestConsoleReceipt = (request:object) => receipts.get(request);

/** Consolidated enrolled-customer boundary, before route handlers or metadata delivery.
 * Managed runtimes use their existing key-bound employee assignment; they never acquire
 * a fabricated customer enrollment, configured agent, cloud user, or workspace here.
 */
export async function admitCustomerGuestConsole(req:Request,res:Response,operationId:string,params:Record<string,string>):Promise<void> {
  if (!operations.has(operationId)) return;
  if (!isAuthenticatedLocalSdkRequest(req) ||
      !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) throw Error('Private guest operator required');
  const storage=container.resolve<FileStorageManager>('StorageManager');
  const owner=readCustomerGuestLocalOwner();
  const local=process.env.AGLIT_LOCAL_GUEST==='1';
  const deviceId=getLocalSessionDeviceId();
  const configuration=local?await storage.get('customer-local-guest-configuration-v1','agent'):null;
  const managed=!local && managedRuntimeRegistry.filter(entry=>entry.deviceId===deviceId).length===1
    ? await resolveKeyBoundEmployeeScope(storage,deviceId):null;
  if(local && (!owner || !matchesCustomerGuestLocalConfigurationReceipt(configuration,owner)))throw Error('Configured guest owner required');
  if(!local && !managed)throw Error('Key-bound managed guest required');
  const receipt=local?configuration as {agentId:string}:managed!;
  const snapshot=JSON.stringify(local?configuration:managed);
  const sessions=new Set<string>();
  const sources:Record<string,unknown>[]=[params,req.query];
  if(req.body!==undefined){
    if(!req.body||typeof req.body!=='object'||Array.isArray(req.body))throw Error('Closed guest operation body required');
    sources.push(req.body);
    if(req.body.target!==undefined){
      if(!req.body.target || typeof req.body.target!=='object' || Array.isArray(req.body.target))throw Error('Exact stream target required');
      const target=req.body.target as Record<string,unknown>;
      sources.push(target);
      if(target.chatSessionId!==undefined && target.chatSessionId!==params.sessionId)throw Error('Original stream chat required');
      if(target.registeredDeviceId!==undefined && target.registeredDeviceId!==deviceId)throw Error('Original guest stream required');
    }
  }
  for(const source of sources){
    if(source.agentId!==undefined && source.agentId!==receipt.agentId)throw Error('Guest agent scope denied');
    if(source.deviceId!==undefined && source.deviceId!==getLocalSessionDeviceId())throw Error('Guest device scope denied');
    if(source.workspaceId!==undefined && (!managed || source.workspaceId!==managed.workspaceId))throw Error('Guest workspace scope denied');
    if(['ownerId','local_installation_id'].some(key=>source[key]!==undefined))throw Error('Guest owner scope cannot be selected');
    if(source.chatSessionId!==undefined && source.chatSessionId!==params.sessionId)throw Error('Original chat selector required');
    if(source.registeredDeviceId!==undefined && source.registeredDeviceId!==deviceId)throw Error('Original guest device required');
    if(source.primaryLaptopDeviceId!==undefined && source.primaryLaptopDeviceId!==deviceId)throw Error('Original guest host required');
    for(const key of ['sessionId','forkSessionId'])if(source[key]!==undefined){
      if(typeof source[key]!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(source[key] as string))throw Error('Stored guest chat required');
      sessions.add(source[key] as string);
    }
  }
  if(operationId==='providerStreamPublic' && req.body && Object.keys(req.body).some(key=>!['agentId','query','message','sessionId','voiceMode','attachments','queuedMessageId'].includes(key)))throw Error('Unknown native chat input');
  if(operationId==='activeChatsStream' && req.query.tasksOnly!==undefined)throw Error('Task stream requires separate canonical task scope');
  if(['listChats','providerStreamPublic'].includes(operationId) && !sources.some(source=>source.agentId===receipt.agentId))throw Error('Configured guest agent required');
  if(operationId==='initSession' && !sources.some(source=>source.agentId===receipt.agentId))throw Error('Configured guest agent required');
  const check=async()=>{
    if(!hasValidLocalSdkHttpAuthorization(req.headers)||getLocalSessionDeviceId()!==deviceId)throw Error('Guest SDK custody changed');
    const current=local?await storage.get('customer-local-guest-configuration-v1','agent'):await resolveKeyBoundEmployeeScope(storage,deviceId);
    if(JSON.stringify(current)!==snapshot || JSON.stringify(readCustomerGuestLocalOwner())!==JSON.stringify(owner))throw Error('Guest authority changed');
    for(const sessionId of sessions)assertCanonicalChatScope({userDataPath:storage.userDataPath,sessionId,
      authorizedAgentId:receipt.agentId,requirePersistedScope:true,authorizedDeviceId:getLocalSessionDeviceId()});
    if(['startRemoteCamera','uploadRemoteCameraFrame','stopRemoteCamera'].includes(operationId)){
      if(typeof req.body?.streamId!=='string'||!params.sessionId)throw Error('Original camera stream required');
      const camera=container.resolve(RemoteCameraService).getStream(req.body.streamId);
      if(!camera||camera.agentId!==receipt.agentId||camera.sessionId!==params.sessionId)throw Error('Stored camera scope denied');
    }
    const selectedRtcId=params.webrtcSessionId ?? (req.body?.target && req.body.target.webrtcSessionId);
    if(selectedRtcId!==undefined){
      if(typeof selectedRtcId!=='string'||!params.sessionId)throw Error('Original signaling session required');
      const rtc=container.resolve(RemoteDesktopWebRtcService).getSession(selectedRtcId);
      if(!rtc || rtc.chatSessionId!==params.sessionId || rtc.agentId!==receipt.agentId ||
          rtc.target?.registeredDeviceId && rtc.target.registeredDeviceId!==deviceId ||
          rtc.target?.primaryLaptopDeviceId && rtc.target.primaryLaptopDeviceId!==deviceId ||
          rtc.target?.workspaceId && rtc.target.workspaceId!==managed?.workspaceId)throw Error('Stored signaling scope denied');
      const target=req.body?.target;
      if(target && (target.streamId!==rtc.streamId || target.streamType!==rtc.target?.streamType ||
          target.registeredDeviceId!==rtc.target?.registeredDeviceId))throw Error('Original stream tuple required');
    }
    if(JSON.stringify(readCustomerGuestLocalOwner())!==JSON.stringify(owner))throw Error('Guest owner changed');
  };
  await check();
  receipts.set(req,Object.freeze({agentId:receipt.agentId,assertCurrent:check,
    canReadSession:(sessionId:string,agentId:string)=>{
      if(agentId!==receipt.agentId)return false;
      try{assertCanonicalChatScope({userDataPath:storage.userDataPath,sessionId,authorizedAgentId:receipt.agentId,requirePersistedScope:true,authorizedDeviceId:deviceId});return true;}catch{return false;}
    }}));
  // Revoke long-lived SSE/data streams when enrollment, SDK custody or stored chat changes.
  let checking=false;
  const timer=setInterval(()=>{if(checking)return;checking=true;void check().catch(()=>res.destroy()).finally(()=>{checking=false;});},5000);
  timer.unref();
  const stop=()=>{clearInterval(timer);req.removeListener('aborted',stop);res.removeListener('close',stop);res.removeListener('finish',stop);};
  req.once('aborted',stop);res.once('close',stop);res.once('finish',stop);
  if(req.aborted||res.destroyed||res.writableEnded)stop();
}
