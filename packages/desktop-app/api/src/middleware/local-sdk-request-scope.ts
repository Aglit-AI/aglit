import { EmployeeManagementService } from '../services/agent/employee-management-service';
import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { isSourceDevelopmentSdkOperator } from '../../source-development-sdk-operator';
import { isOwnedTimelineToolResult, isOwnedToolResult } from './canonical-tool-result-read-scope';
import { customerPhoneScope } from '../services/devices/customer-phone-scope';
import { bindCustomerGuestConsoleReceipt } from '../services/sdk/customer-guest-console-principal';
import { PausedToolService } from '../runtime/desktop-approvals';
import { getTaskDefinitionEmployeeId } from '../services/task/task-definition-contract';
import type { Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { container } from 'tsyringe';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { readCustomerGuestLocalOwner, matchesCustomerGuestLocalConfigurationReceipt } from '../services/user/customer-guest-local-owner';
import { hasValidLocalSdkHttpAuthorization, isAuthenticatedLocalSdkRequest } from '../services/sdk/local-sdk-authorization';
import { assertCanonicalChatScope } from '@aglit-ai/runtime-api/node/conversations/canonical-chat-scope';
import { RemoteCameraService } from '../services/core/camera/remote-camera-service';
import { RemoteDesktopWebRtcService } from '../services/core/desktop/remote-desktop-webrtc-service';
import { nativeDesktopSessionId } from '../services/core/desktop/remote-desktop-host-service';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { RUNTIME_API_ROUTE_DEFS, parseSessionAssetReference, type Task } from '@aglit-ai/types';

// These operations are explicitly declared localSdk in runtime-api.openapi.yaml.
// Routing values only locate records after the private SDK and OS enrollment checks.
const operations = new Set([
  'requestNativeWorkspace', 'streamNativeWorkspace',
  'answerCodexVoiceOffer', 'stopCodexVoiceCall',
  'getAgentCodexMemories', 'updateAgentCodexMemory', 'getAgentModelCatalog', 'updateAgentModelSelection', 'updateAgentApprovalSettings', 'updateAgentName', 'updateAgentSystemPrompt', 'getAgentSkillOverview', 'updateAgentSkills', 'updateAgentSkill',
  'getAgentDevices','attachAgentDevice','listEmployeeStreamDevices',
  'getUserSettings','updateUserSettings','getSystemSettings','updateAnywhereAccess',
  'approveToolPublic','rejectToolPublic','getSessionQueue','executeAgentTool','startRemoteCamera','uploadRemoteCameraFrame','stopRemoteCamera','listChats','activeChatsStream','providerStreamPublic','getSessionLiveStreams','listAgents','getAgent','initSession','getAgentChatConfig','getChat','stopChat',
  'updateAgentMode','updateVoiceMode','getPendingMessage','queuePendingMessage',
  'sessionEventsStream',
  'startDesktopLiveStream','stopDesktopLiveStream','createRemoteDesktopWebRtcSession','connectRemoteDesktopWebRtcHost',
  'getRegisteredDeviceWebRtcVideo','getRegisteredDeviceWebRtcFrame',
  'submitRemoteDesktopWebRtcInput','getRemoteDesktopWebRtcClipboard','setRemoteDesktopWebRtcOffer',
  'setRemoteDesktopWebRtcAnswer','addRemoteDesktopWebRtcIceCandidate','getRemoteDesktopWebRtcEvents',
  'getRemoteDesktopWebRtcSession','deleteRemoteDesktopWebRtcSession','getLiveStreamState',
  'getAgentSessionAsset','getSessionAsset','readSessionAsset',
]);
const nativeDesktopRtcOperations = new Set([
  'getRegisteredDeviceWebRtcVideo','getRegisteredDeviceWebRtcFrame',
  'setRemoteDesktopWebRtcOffer','setRemoteDesktopWebRtcAnswer','addRemoteDesktopWebRtcIceCandidate',
  'getRemoteDesktopWebRtcEvents','getRemoteDesktopWebRtcSession','deleteRemoteDesktopWebRtcSession',
  'submitRemoteDesktopWebRtcInput',
]);

/** Consolidated enrolled-customer boundary, before route handlers or metadata delivery.
 * Native guest receipts and installed employee/device keys bind the SDK operator.
 */
export async function admitLocalSdkRequestScope(req:Request,res:Response,operationId:string,params:Record<string,string>):Promise<void> {
  if (!operations.has(operationId)) return;
  if (!isAuthenticatedLocalSdkRequest(req) ||
      !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) throw Error('Private guest operator required');
  const storage=container.resolve<FileStorageManager>('StorageManager');
  // A private standalone development profile has an OS-local operator, not an employee.
  if (isSourceDevelopmentSdkOperator(req, storage.userDataPath)) return;
  const owner=readCustomerGuestLocalOwner();
  const local=process.env.AGLIT_LOCAL_GUEST==='1';
  const deviceId=getLocalSessionDeviceId();
  const configuration=local?await storage.get('customer-local-guest-configuration-v1','agent'):null;
  // Attachment SDK reads/writes use the same native personal-owner capability as
  // the authenticated tunnel. Tool dispatch uses the same authenticated owner.
  if (!local && ['getAgentDevices', 'attachAgentDevice'].includes(operationId)) {
    const personal = await customerPhoneScope(storage, params.employeeId);
    if (personal) {
      await personal.scope.assertCurrent();
      bindCustomerGuestConsoleReceipt(req, { employeeId: personal.scope.employeeId,
        deviceId: personal.scope.primaryLaptopDeviceId, attachmentOwnerKey: personal.scope.attachmentOwnerKey,
        assertCurrent: personal.scope.assertCurrent, canReadSession: () => false, canReadTask: () => false });
      return;
    }
  }
  if(local && (!owner || !matchesCustomerGuestLocalConfigurationReceipt(configuration,owner)))throw Error('Configured guest owner required');
  // An ordinary installed Desktop is not a managed fleet connector or a sealed
  // customer guest. Bind its OS-local SDK caller to the original installation's
  // existing employee/device/key tuple, then apply the same selector and durable
  // chat checks below. A mutable employee ID alone never admits a caller.
  const installed = !local && !owner
    ? await container.resolve(EmployeeManagementService).getInstalledEmployeeScope(deviceId) : null;
  if (!local && !installed) throw Error('Original installed employee required');
  const receipt = local ? configuration as {employeeId:string} : installed!;
  const phones = await customerPhoneScope(storage, receipt.employeeId);
  const registeredDeviceAllowed = (id: unknown) => id === deviceId || typeof id === 'string' &&
    !!phones?.assignments[0].additionalDeviceIds.includes(id);
  const inventoryPartition = phones?.scope.attachmentOwnerKey;
  if (local && req.body?.deviceId === `agent:${receipt.employeeId}`) req.body.deviceId = deviceId;
  if(operationId==='updateAnywhereAccess') {
    if(Object.keys(params).length || Object.keys(req.query).length ||
       !req.body || Array.isArray(req.body) ||
       Object.keys(req.body).some(key=>!['enableAnywhereAccess','requireTwoFactor'].includes(key)) ||
       typeof req.body.enableAnywhereAccess!=='boolean' ||
       req.body.requireTwoFactor!==undefined&&req.body.requireTwoFactor!==true) throw Error('Closed native settings input required');
  }
  if(operationId==='getUserSettings'||operationId==='getSystemSettings'||operationId==='updateUserSettings'){
    if(Object.keys(params).length||Object.keys(req.query).length)throw Error('Closed native settings scope required');
    if(operationId==='getUserSettings'||operationId==='getSystemSettings'){
      if(req.body!==undefined&&(!req.body||typeof req.body!=='object'||Array.isArray(req.body)||Object.keys(req.body).length))throw Error('Closed native settings input required');
    }else{
      const schema=RUNTIME_API_ROUTE_DEFS.updateUserSettings.requestBodySchema;
      const field=(schema?.properties as Record<string,{type?:string;enum?:unknown[]}>|undefined)?.preferredUIMode;
      if(!schema||schema.additionalProperties!==false||!field||field.type!=='string'||!Array.isArray(field.enum)||
         !req.body||typeof req.body!=='object'||Array.isArray(req.body)||Object.keys(req.body).sort().join(',')!=='preferredUIMode'||
         typeof req.body.preferredUIMode!=='string'||!field.enum.includes(req.body.preferredUIMode))throw Error('Closed native settings input required');
    }
  }

  const desktopSessionId=nativeDesktopSessionId(deviceId,receipt.employeeId);
  const nativeConnect=operationId==='connectRemoteDesktopWebRtcHost';
  // Desktop-only presentations have no persisted chat. Derive their exact
  // selectors from the native enrollment; arbitrary stream-only IDs grant none.
  const desktopPresentationIds=new Set([desktopSessionId,...[
    ['stream-only',deviceId],['stream-only',deviceId,receipt.employeeId],['stream-only','device',receipt.employeeId],
  ].map(parts=>parts.join('-').replace(/[^a-zA-Z0-9_-]+/g,'-').replace(/-+/g,'-').slice(0,180))]);
  const nativeDesktopPresentation=['listEmployeeStreamDevices','startDesktopLiveStream','stopDesktopLiveStream','getSessionLiveStreams','getLiveStreamState'].includes(operationId)&&
    desktopPresentationIds.has(params.sessionId);

  // Registered capture is published by the original native host for an existing
  // signaling session. Its presentation ID is synthetic, not a persisted chat.
  const isOriginalRegisteredCapture = (sessionId: string): boolean => {
    if (!['getRegisteredDeviceWebRtcVideo','getRegisteredDeviceWebRtcFrame'].includes(operationId) ||
        sessionId !== params.sessionId || !desktopPresentationIds.has(sessionId) ||
        typeof params.webrtcSessionId !== 'string') return false;
    const rtc = container.resolve(RemoteDesktopWebRtcService).getSession(params.webrtcSessionId);
    return Boolean(rtc && rtc.chatSessionId === sessionId && rtc.employeeId === receipt.employeeId &&
      typeof rtc.target?.registeredDeviceId === 'string' &&
      registeredDeviceAllowed(rtc.target.registeredDeviceId) &&
      rtc.target.primaryLaptopDeviceId === deviceId &&
      typeof inventoryPartition === 'string' && rtc.target.attachmentOwnerKey === inventoryPartition);
  };

  const snapshot=JSON.stringify(local?configuration:installed);
  const canReadTask = (task: Task): boolean =>
    getTaskDefinitionEmployeeId(task) === receipt.employeeId;
  const sessions=new Set<string>();
  const toolResultReads=new Set<string>();
  const completionProofReads=new Set<string>();
  let callerToolSessionId:string|undefined;
  let nativeDevicePreview = false;
  const sources:Record<string,unknown>[]=[params,req.query];
  if(operationId==='readSessionAsset'){
    // Bind authority to the reference itself, not merely caller-supplied selectors.
    const asset=parseSessionAssetReference(req.body?.reference);
    // This fixed cached image belongs to the authenticated original device, not a
    // chat or root-agent identity. Keep arbitrary files and live capture out of it.
    nativeDevicePreview=asset.employeeId===undefined&&asset.sessionId==='device-latest-frame'&&
      asset.assetPath.join('/')==='desktop/latest.png'&&asset.query.captureMode==='cached'&&
      Object.keys(asset.query).every(key=>['captureMode','devicePreviewVersion','t'].includes(key))&&
      Object.keys(req.body).every(key=>['reference','sessionId'].includes(key));
    if(!nativeDevicePreview&&asset.employeeId!==undefined&&asset.employeeId!==receipt.employeeId ||
       req.body.employeeId!==undefined&&req.body.employeeId!==receipt.employeeId ||
       req.body.sessionId!==undefined&&req.body.sessionId!==asset.sessionId)
      throw Error('Original guest asset scope required');
    sources.push({employeeId:receipt.employeeId,sessionId:asset.sessionId});
  }
  if(req.body!==undefined){
    if(!req.body||typeof req.body!=='object'||Array.isArray(req.body))throw Error('Closed guest operation body required');
    sources.push(req.body);
    if(req.body.target!==undefined){
      if(!req.body.target || typeof req.body.target!=='object' || Array.isArray(req.body.target))throw Error('Exact stream target required');
      const target=req.body.target as Record<string,unknown>;
      sources.push(target);
      if(target.chatSessionId!==undefined && target.chatSessionId!==params.sessionId)throw Error('Original stream chat required');
      if(target.registeredDeviceId!==undefined && !registeredDeviceAllowed(target.registeredDeviceId))throw Error('Original guest stream required');
    }
  }
  for(const source of sources){
    if(source.employeeId!==undefined && source.employeeId!==receipt.employeeId)throw Error('Guest agent scope denied');
    if(source.deviceId!==undefined && source.deviceId!==getLocalSessionDeviceId())throw Error('Guest device scope denied');
    if(source.workspaceId!==undefined)throw Error('Retired scope selector denied');
    if(['ownerId','local_installation_id'].some(key=>source[key]!==undefined))throw Error('Guest owner scope cannot be selected');
    if(source.chatSessionId!==undefined && source.chatSessionId!==params.sessionId)throw Error('Original chat selector required');
    if(source.registeredDeviceId!==undefined && !registeredDeviceAllowed(source.registeredDeviceId))throw Error('Original guest device required');
    if(source.primaryLaptopDeviceId!==undefined && source.primaryLaptopDeviceId!==deviceId)throw Error('Original guest host required');
    for(const key of ['sessionId','forkSessionId','targetSessionId'])if(source[key]!==undefined){
      if(typeof source[key]!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(source[key] as string))throw Error('Stored guest chat required');
      sessions.add(source[key] as string);
    }
  }
  if(nativeConnect){
    const fields=RUNTIME_API_ROUTE_DEFS.connectRemoteDesktopWebRtcHost.requestBodySchema?.properties as Record<string,{type?:string;enum?:unknown[]}>|undefined;
    if(!fields || !req.body || Object.entries(req.body).some(([key,value])=>{
      if(!Object.prototype.hasOwnProperty.call(fields,key))return true;
      const rule=fields[key];
      if(rule.enum&&!rule.enum.includes(value))return true;
      return rule.type==='integer'?!Number.isSafeInteger(value):rule.type!==undefined&&typeof value!==rule.type;
    }))throw Error('Closed native desktop connect input required');
    if(Object.keys(req.query).some(key=>!RUNTIME_API_ROUTE_DEFS.connectRemoteDesktopWebRtcHost.queryParams.includes(key)))throw Error('Closed native desktop query required');
    if(typeof req.body.sessionId!=='string'||!req.body.sessionId.startsWith('stream-only-')||req.body.streamType!=='desktop')throw Error('Native desktop stream required');
    sessions.delete(req.body.sessionId);
    req.body.sessionId=desktopSessionId;
    req.body.employeeId=receipt.employeeId;
    sessions.add(desktopSessionId);
  }
  const approvals=new Set<string>();
  const harnessPaths:Array<{value:string;allowed:string[]}>=[];
  const storageRoot=fs.realpathSync(storage.userDataPath);
  if(params.toolExecutionId)approvals.add(params.toolExecutionId);
  if(operationId==='executeAgentTool'){
    // Authentication binds the original SDK employee/device and transport chat.
    // Tool lookup, generated action schemas, resource authorization and approvals
    // belong to EmployeeToolExecution and the canonical tool implementation.
    // Never maintain a second tool/action catalog at the HTTP transport boundary.
    const payload=req.body;
    if(!payload || payload.jsonrpc!=='2.0'||payload.method!=='tools/call'||
       !payload.params||typeof payload.params.name!=='string'||
       !payload.params.arguments||typeof payload.params.arguments!=='object'||
       Array.isArray(payload.params.arguments))throw Error('Invalid native tool envelope');
    for(const context of [payload.context,payload.params.context,payload._meta]){
      if(context===undefined)continue;
      if(!context||typeof context!=='object'||Array.isArray(context))
        throw Error('Invalid native tool context');
      if(context.employeeId!==undefined&&context.employeeId!==receipt.employeeId)
        throw Error('Guest agent scope denied');
      for(const key of ['sessionId','conversationSessionId']){
        const id=context[key];
        if(id===undefined)continue;
        if(typeof id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(id))
          throw Error('Stored guest chat required');
        if(id!=='hidden')sessions.add(id);
      }
    }
    // Session paths are custody hints, never arbitrary filesystem authority.
    for(const [key,idKey]of [['sessionPath','sessionId'],['conversationSessionPath','conversationSessionId']]){
      const value=payload._meta?.[key];
      if(value===undefined)continue;
      const id=payload._meta?.[idKey]??payload.context?.sessionId;
      if(typeof value!=='string'||!path.isAbsolute(value)||typeof id!=='string'||!sessions.has(id))
        throw Error('Bound harness session path required');
      harnessPaths.push({value,allowed:[employeeStoragePath(storageRoot,receipt.employeeId,'sessions',id),
        path.join(storageRoot,'sessions',id)]});
    }
    if(sessions.size>1)throw Error('Conflicting native tool chat');
    callerToolSessionId=[...sessions][0];
    // Result and completion selectors reference stored records. Bind these reads
    // to the admitted caller chat; they never establish a new chat capability.
    const args=payload.params.arguments;
    const resultRead=payload.params.name==='p1_system'&&
      ['view_tool_result','wait'].includes(args.action);
    const completion=payload.params.name==='p1_todo'&&args.action==='mark_done'||
      payload.params.name==='p1_system'&&args.action==='respond_to_user';
    if(resultRead){
      if(args.sessionId!==undefined&&args.sessionId!==callerToolSessionId||
         args.session_id!==undefined&&args.session_id!==callerToolSessionId||
         args.employeeId!==undefined&&args.employeeId!==receipt.employeeId||
         args.employee_id!==undefined&&args.employee_id!==receipt.employeeId)
        throw Error('Original tool result chat required');
      const id=args.toolExecutionId??args.tool_execution_id;
      if(id!==undefined){
        if(typeof id!=='string'||!id||!callerToolSessionId)throw Error('Original tool result chat required');
        toolResultReads.add(id);
      }
    }
    if(completion){
      const proof=args.proof;
      if(proof?.filePath!==undefined)throw Error('Scoped native completion evidence required');
      const assertAsset=(reference:unknown)=>{
        if(typeof reference!=='string'||!reference.startsWith('/session-assets/')||/[?#]/.test(reference))
          throw Error('Scoped native completion evidence required');
        const asset=parseSessionAssetReference(reference);
        if(asset.employeeId!==receipt.employeeId||asset.sessionId!==callerToolSessionId||asset.query.path!==undefined)
          throw Error('Scoped native completion evidence required');
      };
      for(const key of ['assetUri','imageAssetUri','thumbnailAssetUri'])
        if(proof?.[key]!==undefined)assertAsset(proof[key]);
      for(const attachment of args.attachments??[]){
        const url=typeof attachment.url==='string'?attachment.url.trim():'';
        if(attachment.path!==undefined||/^file:/i.test(url))throw Error('Scoped native completion evidence required');
        if(url.startsWith('/session-assets/'))assertAsset(url);
      }
      if(proof?.toolExecutionId!==undefined){
        if(typeof proof.toolExecutionId!=='string'||!callerToolSessionId)throw Error('Original completion proof required');
        toolResultReads.add(proof.toolExecutionId);
        completionProofReads.add(proof.toolExecutionId);
      }
    }

  }
  if(operationId==='providerStreamPublic' && req.body && Object.keys(req.body).some(key=>!['employeeId','query','message','sessionId','voiceMode','attachments','queuedMessageId'].includes(key)))throw Error('Unknown native chat input');
  if(operationId==='activeChatsStream' && (req.query.tasksOnly!==undefined||req.query.changes!==undefined))throw Error('Task stream requires separate canonical task scope');
  if(operationId==='providerStreamPublic' && !sources.some(source=>source.employeeId===receipt.employeeId))throw Error('Configured guest agent required');
  if(operationId==='initSession' && !sources.some(source=>source.employeeId===receipt.employeeId))throw Error('Configured guest agent required');
  // Request-local binding established only from an admitted original pending
  // record. Consuming that business record does not revoke this request's scope.
  // A new request has no binding and must still find the original pending record.
  const decisionScopes=new Map<string,{sessionId:string;requestedAt:string}>();
  const isDecisionRequest=operationId==='approveToolPublic'||operationId==='rejectToolPublic';
  const check=async()=>{
    await phones?.scope.assertCurrent();
    if(!hasValidLocalSdkHttpAuthorization(req.headers)||getLocalSessionDeviceId()!==deviceId)throw Error('Guest SDK custody changed');
    if(fs.realpathSync(storage.userDataPath)!==storageRoot||harnessPaths.some(binding=>!binding.allowed.includes(fs.realpathSync(binding.value))))throw Error('Harness session path custody changed');
    const current=local?await storage.get('customer-local-guest-configuration-v1','agent'):
      await container.resolve(EmployeeManagementService).getInstalledEmployeeScope(deviceId);
    if(JSON.stringify(current)!==snapshot || JSON.stringify(readCustomerGuestLocalOwner())!==JSON.stringify(owner))throw Error('Guest authority changed');
    const selectedRtcId=params.webrtcSessionId ?? (req.body?.target && req.body.target.webrtcSessionId);
    const selectedRtc=typeof selectedRtcId==='string'?container.resolve(RemoteDesktopWebRtcService).getSession(selectedRtcId):null;
    // The original enrolled operator may repeat a metadata-free deletion after
    // a runtime restart has already removed its synthetic desktop session.
    const absentNativeRtcDelete=!selectedRtc && operationId==='deleteRemoteDesktopWebRtcSession' &&
      params.sessionId===desktopSessionId && typeof params.webrtcSessionId==='string' &&
      Object.keys(params).every(key=>['sessionId','webrtcSessionId'].includes(key)) &&
      Object.keys(req.query).every(key=>['employeeId','deviceId'].includes(key)) &&
      (req.body===undefined || Object.keys(req.body).length===0);
    const nativeRtc=absentNativeRtcDelete || nativeDesktopRtcOperations.has(operationId) &&
      params.sessionId===desktopSessionId && selectedRtc?.chatSessionId===desktopSessionId &&
      selectedRtc.employeeId===receipt.employeeId;
    for(const sessionId of sessions){
      if(nativeDevicePreview&&sessionId==='device-latest-frame')continue;
      if(isOriginalRegisteredCapture(sessionId))continue;
      if(sessionId===desktopSessionId&&(nativeConnect||nativeRtc)||nativeDesktopPresentation&&sessionId===params.sessionId)continue;
      assertCanonicalChatScope({userDataPath:storage.userDataPath,sessionId,
        authorizedEmployeeId:receipt.employeeId,requirePersistedScope:true,authorizedDeviceId:getLocalSessionDeviceId()});
    }
    for(const id of toolResultReads){
      const isWait=req.body.params.arguments.action==='wait';
      if(!callerToolSessionId||!isOwnedToolResult({userDataPath:storageRoot,
          employeeId:receipt.employeeId,sessionId:callerToolSessionId,deviceId,toolExecutionId:id,
          requireUniqueMatch:isWait})&&
          // Completed proofs may survive only in the session timeline.
          (isWait||!await isOwnedTimelineToolResult({userDataPath:storageRoot,
            employeeId:receipt.employeeId,sessionId:callerToolSessionId,deviceId,toolExecutionId:id}))){
        if(completionProofReads.has(id))throw Error('Original completion proof required');
        approvals.add(id);
      }
    }
    if(['startRemoteCamera','uploadRemoteCameraFrame','stopRemoteCamera'].includes(operationId)){
      if(typeof req.body?.streamId!=='string'||!params.sessionId)throw Error('Original camera stream required');
      const camera=container.resolve(RemoteCameraService).getStream(req.body.streamId);
      if(!camera||camera.employeeId!==receipt.employeeId||camera.sessionId!==params.sessionId)throw Error('Stored camera scope denied');
    }
    for(const id of approvals){
      const service=container.resolve(PausedToolService);await service.ensureStorageLoaded();
      // Recovery after a guest restart must read the original session's durable
      // tool-use receipt before testing this exact approval ID.
      for(const sessionId of sessions){
        assertCanonicalChatScope({userDataPath:storage.userDataPath,sessionId,authorizedEmployeeId:receipt.employeeId,requirePersistedScope:true,authorizedDeviceId:deviceId});
        await service.rehydratePendingApprovalsForSession(sessionId,receipt.employeeId);
      }
      const pending=service.getPendingApproval(id);
      const bound=isDecisionRequest?decisionScopes.get(id):undefined;
      if(pending){
        if(pending.employeeId!==receipt.employeeId||typeof pending.sessionId!=='string'||typeof pending.requestedAt!=='string')throw Error('Original pending approval required');
        if(!bound&&pending.status!=='pending')throw Error('Original pending approval required');
        if(bound&&(bound.sessionId!==pending.sessionId||bound.requestedAt!==pending.requestedAt))throw Error('Original approval changed');
      }else if(!bound)throw Error('Original pending approval required');
      const sessionId=pending?.sessionId??bound!.sessionId;
      assertCanonicalChatScope({userDataPath:storage.userDataPath,sessionId,authorizedEmployeeId:receipt.employeeId,requirePersistedScope:true,authorizedDeviceId:deviceId});
      if(sessions.size && !sessions.has(sessionId))throw Error('Original approval chat required');
      if(isDecisionRequest&&pending&&!bound)decisionScopes.set(id,{sessionId,requestedAt:pending.requestedAt});
    }
    if(selectedRtcId!==undefined){
      if(typeof selectedRtcId!=='string'||!params.sessionId)throw Error('Original signaling session required');
      const rtc=selectedRtc;
      if(!rtc && !absentNativeRtcDelete || rtc && (rtc.chatSessionId!==params.sessionId || rtc.employeeId!==receipt.employeeId ||
          rtc.target?.registeredDeviceId && !registeredDeviceAllowed(rtc.target.registeredDeviceId) ||
          rtc.target?.primaryLaptopDeviceId && rtc.target.primaryLaptopDeviceId!==deviceId ||
          rtc.target?.attachmentOwnerKey && rtc.target.attachmentOwnerKey!==inventoryPartition))throw Error('Stored signaling scope denied');
      const target=req.body?.target;
      if(target && (!rtc || target.streamId!==rtc.streamId || target.streamType!==rtc.target?.streamType ||
          target.registeredDeviceId!==rtc.target?.registeredDeviceId))throw Error('Original stream tuple required');
    }
    if(JSON.stringify(readCustomerGuestLocalOwner())!==JSON.stringify(owner))throw Error('Guest owner changed');
  };
  await check();
  bindCustomerGuestConsoleReceipt(req,{employeeId:receipt.employeeId,deviceId,assertCurrent:check,
    canReadTask,
    canReadSession:(sessionId:string,employeeId:string)=>{
      if(employeeId!==receipt.employeeId)return false;
      if(isOriginalRegisteredCapture(sessionId))return true;
      if(nativeDesktopPresentation&&sessionId===params.sessionId)return true;
      try{assertCanonicalChatScope({userDataPath:storage.userDataPath,sessionId,authorizedEmployeeId:receipt.employeeId,requirePersistedScope:true,authorizedDeviceId:deviceId});return true;}catch{return false;}
    }});
  // Revoke long-lived SSE/data streams when enrollment, SDK custody or stored chat changes.
  let checking=false;
  const timer=setInterval(()=>{if(checking)return;checking=true;void check().catch(()=>res.destroy()).finally(()=>{checking=false;});},5000);
  timer.unref();
  const stop=()=>{clearInterval(timer);req.removeListener('aborted',stop);res.removeListener('close',stop);res.removeListener('finish',stop);};
  req.once('aborted',stop);res.once('close',stop);res.once('finish',stop);
  if(req.aborted||res.destroyed||res.writableEnded)stop();
}
