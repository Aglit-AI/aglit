import { EmployeeManagementService } from '../services/agent/employee-management-service';
import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { isSourceDevelopmentSdkOperator } from '../../source-development-sdk-operator';
import { customerPhoneScope } from '../services/devices/customer-phone-scope';
import { isOwnedToolResult } from './canonical-tool-result-read-scope';
import { assertManagedCustomToolScope } from './managed-custom-tool-scope';
import { bindCustomerGuestConsoleReceipt } from '../services/sdk/customer-guest-console-principal';
import { readCustomerGuestAideEvidence, type CustomerGuestAideEvidence } from './customer-guest-aide-evidence';
export { customerGuestConsoleReceipt } from '../services/sdk/customer-guest-console-principal';
import { PausedToolService } from '../runtime/desktop-approvals';
import { TaskService } from '../services/task/task-service';
import { getTaskDefinitionEmployeeId } from '../services/task/task-definition-contract';
import type { Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { container } from 'tsyringe';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { readCustomerGuestLocalOwner, matchesCustomerGuestLocalConfigurationReceipt } from '../services/user/customer-guest-local-owner';
import { hasValidLocalSdkHttpAuthorization, isAuthenticatedLocalSdkRequest } from '../services/sdk/local-sdk-authorization';
import { assertCanonicalChatScope } from '@aglit-ai/runtime-api/node/conversations/canonical-chat-scope';
import { resolveKeyBoundEmployeeScope } from '../services/devices/employee-device-scope';
import { getManagedResourcesSnapshot, getManagedWorkspaceDeviceAssignments } from '../services/workspace/workspace-service';
import { validateGeneratedToolInput, omitToolExecutionEnvelope } from '../services/tool/tool-input-schema-validation';
import { managedRuntimeRegistry } from '../services/core/managed-runtime-data';
import { RemoteCameraService } from '../services/core/camera/remote-camera-service';
import { RemoteDesktopWebRtcService } from '../services/core/desktop/remote-desktop-webrtc-service';
import { nativeDesktopSessionId } from '../services/core/desktop/remote-desktop-host-service';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { RUNTIME_API_ROUTE_DEFS, TOOL_SCHEMAS, parseSessionAssetReference, type Task } from '@aglit-ai/types';

// These operations are explicitly declared localSdk in runtime-api.openapi.yaml.
// Routing values only locate records after the private SDK and OS enrollment checks.
const operations = new Set([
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

const denialReasons = new Map([
  ['Private guest operator required', 'sdk_operator_required'],
  ['Configured guest owner required', 'configured_owner_required'],
  ['Configured guest agent required', 'configured_agent_required'],
  ['Guest agent scope denied', 'guest_agent_denied'],
  ['Guest device scope denied', 'guest_device_denied'],
  ['Guest workspace scope denied', 'guest_workspace_denied'],
  ['Guest owner scope cannot be selected', 'guest_owner_selector_denied'],
  ['Original chat selector required', 'chat_selector_denied'],
  ['Original guest device required', 'guest_registered_device_denied'],
  ['Original guest host required', 'guest_host_denied'],
  ['Stored guest chat required', 'chat_selector_invalid'],
  ['Closed guest operation body required', 'operation_body_invalid'],
  ['Guest owner changed', 'native_owner_changed'],
  ['Harness session path custody changed', 'harness_path_changed'],

  ['Key-bound managed guest required', 'managed_owner_required'],
  ['Guest SDK custody changed', 'sdk_custody_changed'],
  ['Guest authority changed', 'native_authority_changed'],
  ['Closed native product tool input required', 'tool_envelope_invalid'],
  ['Native schema target denied', 'schema_target_denied'],
  ['Canonical tool result input required', 'tool_result_schema_invalid'],
  ['Closed native tool context required', 'tool_context_invalid'],
  ['Closed native acknowledgement required', 'acknowledgement_input_invalid'],
  ['Original configured native tool required', 'native_tool_schema_or_agent_invalid'],
  ['Closed native final reply required', 'native_final_reply_input_invalid'],
  ['Canonical original host VM action required', 'native_system_action_unavailable'],
  ['Scoped native completion evidence required', 'native_completion_evidence_denied'],
  ['Original native tool transport required', 'native_tool_transport_invalid'],
  ['Original saved native focus required', 'native_focus_scope_invalid'],
  ['Actual native Codex invocation required', 'native_provider_invocation_missing'],
  ['Original native Codex invocation changed', 'native_provider_invocation_changed'],
  ['Native guest terminal policy required', 'terminal_policy_invalid'],
  ['Original tool result chat required', 'tool_result_transport_invalid'],
  ['Stored execution identity required', 'tool_result_selector_invalid'],
  ['Invalid session scope', 'chat_scope_invalid'],
  ['Invalid canonical session owner', 'chat_owner_invalid'],
  ['Persisted session scope is unavailable', 'chat_scope_missing'],
  ['Persisted session owner is unavailable', 'chat_owner_missing'],
  ['Canonical session runtime access denied', 'chat_device_denied'],
  ['Canonical owner access denied', 'chat_owner_denied'],
  ['Conflicting session owner', 'chat_owner_conflict'],
  ['Closed tool result identity required', 'tool_result_identity_invalid'],
  ['Original tool result directory required', 'tool_result_directory_denied'],
  ['Bounded tool result directory required', 'tool_result_directory_limit'],
  ['Original tool result file required', 'tool_result_file_denied'],
  ['Unambiguous original wait receipt required', 'tool_result_ambiguous'],
  ['Bounded tool result required', 'tool_result_size_limit'],
  ['Tool result changed during admission', 'tool_result_changed_during_read'],
  ['Stored tool execution receipt required', 'tool_result_metadata_missing'],
  ['Stored tool result ownership denied', 'tool_result_ownership_denied'],
  ['Tool result changed before admission', 'tool_result_changed_before_admission'],
  ['Original pending approval required', 'pending_approval_missing'],
  ['Original approval chat required', 'pending_approval_chat_denied'],
  ['Original native reply proof required', 'reply_proof_scope_denied'],
]);

/** A scoped native caller supplied arguments outside the generated action schema. */
export class CustomerGuestToolInputError extends Error {
  constructor() { super('Native tool input does not match the generated action schema'); }
}

/** Backend diagnostics expose only closed reason codes, never exception text or record data. */
export function customerGuestConsoleDenialReason(error: unknown): string {
  return error instanceof Error ? denialReasons.get(error.message) ?? 'scope_denied_unknown' : 'scope_denied_unknown';
}

/** Consolidated enrolled-customer boundary, before route handlers or metadata delivery.
 * Managed runtimes use their existing key-bound employee assignment; they never acquire
 * a fabricated customer enrollment, configured agent, cloud user, or workspace here.
 */
export async function admitCustomerGuestConsole(req:Request,res:Response,operationId:string,params:Record<string,string>):Promise<void> {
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
  const managed=!local && managedRuntimeRegistry.filter(entry=>entry.deviceId===deviceId).length===1
    ? await resolveKeyBoundEmployeeScope(storage,deviceId):null;
  // Registry SDK reads/writes use the same native personal-owner capability as
  // the authenticated tunnel. Do not make unrelated guest-console tools public.
  if (!local && !managed && ['getAgentDevices', 'attachAgentDevice'].includes(operationId)) {
    const personal = await customerPhoneScope(storage, params.employeeId);
    if (personal) {
      await personal.scope.assertCurrent();
      bindCustomerGuestConsoleReceipt(req, { employeeId: personal.scope.employeeId,
        deviceId: personal.scope.primaryLaptopDeviceId, workspaceId: personal.scope.workspaceId,
        assertCurrent: personal.scope.assertCurrent, canReadSession: () => false, canReadTask: () => false });
      return;
    }
  }
  if(local && (!owner || !matchesCustomerGuestLocalConfigurationReceipt(configuration,owner)))throw Error('Configured guest owner required');
  // An ordinary installed Desktop is not a managed fleet connector or a sealed
  // customer guest. Bind its OS-local SDK caller to the original installation's
  // existing employee/device/key tuple, then apply the same selector and durable
  // chat checks below. A mutable employee ID alone never admits a caller.
  const installed = !local && !owner && !managed && managedRuntimeRegistry.length === 0 &&
    process.env.AGLIT_MANAGED_DEVICE !== '1' && process.env.AGLIT_MANAGED_RUNTIME !== '1' &&
    !process.env.AGLIT_MANAGED_DEVICE_ID
    ? await container.resolve(EmployeeManagementService).getInstalledEmployeeScope(deviceId) : null;
  if(!local && !managed && !installed)throw Error('Key-bound managed guest required');
  const receipt=local?configuration as {employeeId:string}:(managed ?? installed)!;
  const phones = local ? await customerPhoneScope(storage, receipt.employeeId) : null;
  const registeredDeviceAllowed = (id: unknown) => id === deviceId || typeof id === 'string' &&
    !!phones?.assignments[0].additionalDeviceIds.includes(id);
  const inventoryPartition = managed?.workspaceId ?? phones?.scope.workspaceId;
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

  const snapshot=JSON.stringify(local?configuration:(managed ?? installed));
  let aideEvidenceRead=false;
  const aideEvidence=new Map<string,CustomerGuestAideEvidence>();
  let managedTaskIds=new Set<string>();
  const canReadTask=(task:Task):boolean=>{
    if(getTaskDefinitionEmployeeId(task)!==receipt.employeeId)return false;
    // Selected code-owned resources are authoritative; a task's claimed source
    // or managedSource metadata cannot enroll it in this set.
    if(managed&&managedTaskIds.has(task.id))return true;
    if(!managed||task.source===`workspace:${managed.workspaceId}`)return true;
    const evidence=aideEvidenceRead&&task.source==='aide-experiment'?aideEvidence.get(task.id):undefined;
    if(evidence && task.parentTaskId===evidence.parentTaskId &&
       (task as unknown as Record<string,unknown>).chatSessionId===evidence.sessionId)return true;
    // Chat creation and its Aide controller retain this same persisted task.
    // Neither source tag grants access: the original chat must own the task.
    if(task.source==='chat-session'||task.source==='aide-chat-request'){
      const target=task.chatTarget;
      const sessionId=(task as unknown as Record<string,unknown>).chatSessionId;
      if(typeof sessionId!=='string'||target&&(target.deviceId!==deviceId||
         target.employeeId!==receipt.employeeId||target.sessionId!==sessionId))return false;
      try{
        assertCanonicalChatScope({userDataPath:storage.userDataPath,
          sessionId,authorizedEmployeeId:receipt.employeeId,
          requirePersistedScope:true,authorizedDeviceId:deviceId,requiredTaskId:task.id});
        return true;
      }catch{return false;}
    }
    // Pipeline creates this one device-owned system task outside the workspace
    // task source. Its persisted chat must still pass the normal enrolled scope.
    const chatTarget=task.chatTarget;
    if(task.source!=='system'||task.isSystemTask!==true||
       task.systemTaskKey!==`pipeline-device-maintenance:${deviceId}`||
       !chatTarget||chatTarget.deviceId!==deviceId||
       chatTarget.employeeId!==receipt.employeeId||
       typeof chatTarget.sessionId!=='string')return false;
    try{
      assertCanonicalChatScope({userDataPath:storage.userDataPath,
        sessionId:chatTarget.sessionId,authorizedEmployeeId:receipt.employeeId,
        requirePersistedScope:true,authorizedDeviceId:deviceId});
      return true;
    }catch{return false;}
  };
  const sessions=new Set<string>();
  const transportSessions=new Set<string>();
  const toolResultReads=new Set<string>();
  const completionProofReads=new Set<string>();
  let managedCustomTool: { id: string; args: Record<string, unknown> } | undefined;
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
    if(source.workspaceId!==undefined && source.workspaceId!==inventoryPartition)throw Error('Guest workspace scope denied');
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
      if(!Object.hasOwn(fields,key))return true;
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
  const tasks=new Set<string>(),approvals=new Set<string>();
  const harnessPaths:Array<{value:string;allowed:string[]}>=[];
  const storageRoot=fs.realpathSync(storage.userDataPath);
  let delegatedTeamSnapshot:string|null=null;
  let deviceMetrics=false;
  let assertNativeCustomerControl:(()=>Promise<void>)|undefined;
  let assertOwnedTodoCancellation:(()=>Promise<void>)|undefined;
  let assertOwnedNativeFocus:(()=>Promise<void>)|undefined;
  if(params.toolExecutionId)approvals.add(params.toolExecutionId);
  if(operationId==='executeAgentTool'){
    const payload=req.body;
    if(!payload || Object.keys(payload).some(key=>!['jsonrpc','id','method','params','context','_meta','profiles'].includes(key)) ||
        payload.jsonrpc!=='2.0'||typeof payload.id!=='string'||payload.id.length>256||payload.method!=='tools/call'||
        !payload.params||Object.keys(payload.params).some(key=>!['name','arguments'].includes(key))||
        typeof payload.params.name!=='string'||payload.params.name.length>256||
        (!managed&&!['p1_task','p1_chat','p1_todo','p1_approvals','p1_system','p1_vm','p1_terminal','p1_file','p1_browser_use','p1_computer_use'].includes(payload.params.name))||
        !payload.params.arguments||typeof payload.params.arguments!=='object'||Array.isArray(payload.params.arguments))throw Error('Closed native product tool input required');
    if(managed&&!Object.prototype.hasOwnProperty.call(TOOL_SCHEMAS,payload.params.name))
      managedCustomTool={id:payload.params.name,args:payload.params.arguments};
    const toolAction=payload.params.arguments.action;
    // VM control retains the original Host lease and canonical persisted chat;
    // harness hints below never grant another VM or session authority.
    const originalHostVmControl=!managed&&(payload.params.name==='p1_vm'||payload.params.name==='p1_system'&&toolAction==='host_vm_control');
    if(originalHostVmControl&&!validateGeneratedToolInput(payload.params.name,payload.params.arguments).ok)throw new CustomerGuestToolInputError();
    // SDK custody and the current enrolled native owner authorize this device read.
    // Session/source hints grant nothing, and readiness must not create a chat.
    // Settings tools replace the already-admitted device settings APIs. They use
    // the same native owner receipt, not a fabricated chat or a source/user hint.
    const nativeSettingsControl=!managed&&payload.params.name==='p1_system'&&
      ['model_proxy_read','model_proxy','get_agent_settings','update_agent_settings'].includes(toolAction);
    if(nativeSettingsControl){
      if(params.employeeId!==receipt.employeeId||payload.context?.employeeId!==receipt.employeeId||
         payload.params.arguments.employee_id!==undefined&&payload.params.arguments.employee_id!==receipt.employeeId||
         payload.profiles!==undefined||!validateGeneratedToolInput('p1_system',payload.params.arguments).ok)
        throw Error('Original native settings scope required');
      // The final check() below revalidates the original owner before binding settings authority.
    }
    const localDeviceMetrics=(local||!!installed)&&!managed&&payload.params.name==='p1_system'&&toolAction==='computer_metrics';
    if(localDeviceMetrics){
      const sessionId=payload.context?.sessionId;
      if(params.employeeId!==receipt.employeeId||payload.context?.employeeId!==receipt.employeeId||
         typeof sessionId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(sessionId)||
         payload._meta?.sessionId!==sessionId||payload._meta?.conversationSessionId!==sessionId||
         payload._meta?.persistExecution!==false||payload.profiles!==undefined||
         Object.keys(payload._meta??{}).some(key=>!['source','sessionId','conversationSessionId','persistExecution'].includes(key))||
         !validateGeneratedToolInput('p1_system',payload.params.arguments).ok)
        throw Error('Closed native product tool input required');
    }
    // The local SDK + current native owner receipt authorize the product UI to
    // cancel one existing todo in its own persisted chat. Audit hints such as
    // source/userInitiated never establish that authority. MCP calls retain the
    // original live provider-process requirement, including cancellations.
    const args=payload.params.arguments;
    if(!managed&&payload.params.name==='p1_terminal'){
      // Keep the provider's native PTY owner/chat refresh mandatory. External
      // GUI terminal selectors do not carry that registry ownership receipt.
      const persist=payload._meta?.persistExecution;
      if(persist!==undefined&&persist!==true ||
         [args.windowId,payload._meta?.terminalSessionId].some(value=>
           typeof value==='string'&&/^(osa-terminal-|external-)/.test(value.trim())))
        throw Error('Native guest terminal policy required');
    }
    const ownerTodoCancellation=!managed&&payload.params.name==='p1_todo'&&
      payload._meta?.source==='user'&&toolAction==='mark_done'&&
      args.cancelledType==='no_longer_needed'&&args.cancelledReason==='Cancelled by user'&&
      Object.keys(args).every(key=>['action','todoId','cancelledType','cancelledReason',
        'x_aglit_ai_tool_reason','x_aglit_ai_risk_score','__userInitiated'].includes(key));
    if(ownerTodoCancellation){
      const sessionId=payload.context?.sessionId;
      if(params.employeeId!==receipt.employeeId||payload.context?.employeeId!==receipt.employeeId||
         typeof sessionId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(sessionId)||
         payload._meta?.sessionId!==sessionId||payload._meta?.conversationSessionId!==sessionId||
         payload.profiles!==undefined||!validateGeneratedToolInput('p1_todo',args).ok)
        throw Error('Canonical owned todo cancellation required');
      const todoId=args.todoId;
      const {SessionTodoService}=await import('../services/chat/session-todo-service');
      assertOwnedTodoCancellation=async()=>{
        assertCanonicalChatScope({userDataPath:storageRoot,sessionId,authorizedEmployeeId:receipt.employeeId,
          requirePersistedScope:true,authorizedDeviceId:deviceId});
        const todo=await container.resolve(SessionTodoService).getItem(receipt.employeeId,sessionId,todoId);
        if(!todo||todo.id!==todoId||todo.type==='message')throw Error('Original owned todo required');
      };
      await assertOwnedTodoCancellation();
    }
    // A completed turn does not revoke the original operator's exact saved target.
    // The SDK/native owner and persisted chat grant this one action, not source hints.
    const ownerNativeFocus=!managed&&process.platform==='darwin'&&payload._meta?.source==='user'&&
      ['p1_browser_use','p1_computer_use'].includes(payload.params.name)&&toolAction==='focus';
    if(ownerNativeFocus){
      const sessionId=payload.context?.sessionId;
      if(params.employeeId!==receipt.employeeId||payload.context?.employeeId!==receipt.employeeId||
         typeof sessionId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(sessionId)||
         payload._meta?.sessionId!==sessionId||payload._meta?.conversationSessionId!==sessionId||
         payload.profiles!==undefined||Object.keys(args).some(key=>!['action','stream_id',
           'x_aglit_ai_tool_reason','x_aglit_ai_risk_score','__userInitiated'].includes(key))||
         !validateGeneratedToolInput(payload.params.name,args).ok)
        throw Error('Original saved native focus required');
      const {getCodexNativeControlService,nativeControlContext}=await import('../services/provider/adapters/codex-native-control-mirror');
      const context=nativeControlContext({employeeId:receipt.employeeId,sessionId,
        sessionPath:employeeStoragePath(storageRoot, receipt.employeeId, 'sessions', sessionId)});
      assertOwnedNativeFocus=async()=>{
        assertCanonicalChatScope({userDataPath:storageRoot,sessionId,authorizedEmployeeId:receipt.employeeId,
          requirePersistedScope:true,authorizedDeviceId:deviceId});
        await getCodexNativeControlService().assertFocusStream(context,args.stream_id,payload.params.name==='p1_browser_use');
      };
      await assertOwnedNativeFocus();
    }
    const nativeCustomerControl=!managed&&!ownerTodoCancellation&&!ownerNativeFocus && (
      ['p1_browser_use','p1_computer_use','p1_terminal','p1_file','p1_todo'].includes(payload.params.name) ||
      payload.params.name==='p1_system'&&['speak','wait','view_tool_result','view_action_input_schema','respond_to_user'].includes(toolAction));
    if(nativeCustomerControl){
      if(params.employeeId!==receipt.employeeId)
        throw Error('Original configured native tool required');
      if(payload.params.name==='p1_todo'&&!['add','view','mark_done'].includes(toolAction))throw Error('Canonical native session todo action required');
      if(payload.params.name==='p1_system'&&toolAction==='view_action_input_schema'&&
         !['p1_task','p1_chat','p1_todo','p1_approvals','p1_system','p1_vm','p1_terminal','p1_file','p1_browser_use','p1_computer_use'].includes(payload.params.arguments.tool_name??payload.params.arguments.toolName))throw Error('Native schema target denied');
      const sessionId=payload.context?.sessionId;
      if(typeof sessionId!=='string'||payload.context?.employeeId!==receipt.employeeId||
         payload._meta?.sessionId!==sessionId||payload._meta?.conversationSessionId!==sessionId||
         payload._meta?.source!=='mcp_stdio')throw Error('Original native tool transport required');
      const {getActiveProviderInvocations,getProviderInvocationEntry}=await import('../services/chat/chat-orchestrator-service');
      const active=()=>getActiveProviderInvocations(true,'runtime').filter(entry=>
        entry.employeeId===receipt.employeeId&&entry.sessionId===sessionId&&entry.provider==='codex'&&
        entry.status==='active'&&entry.providerProcessAlive===true);
      const live=active();
      const original=live.length===1?getProviderInvocationEntry(live[0].streamId):undefined;
      const process=original?.process,kill=process?.kill,pid=original?.pid;
      if(!original||!process||typeof kill!=='function'||!pid||original.syntheticPendingApproval)
        throw Error('Actual native Codex invocation required');
      assertNativeCustomerControl=async()=>{
        assertCanonicalChatScope({userDataPath:storageRoot,sessionId,authorizedEmployeeId:receipt.employeeId,
          requirePersistedScope:true,authorizedDeviceId:deviceId});
        const entries=active(),current=entries.length===1?getProviderInvocationEntry(entries[0].streamId):undefined;
        if(current!==original||current.process!==process||current.process?.kill!==kill||current.pid!==pid||current.syntheticPendingApproval)
          throw Error('Original native Codex invocation changed');
      };
      await assertNativeCustomerControl();
      if(!validateGeneratedToolInput(payload.params.name,payload.params.arguments).ok)
        throw new CustomerGuestToolInputError();
      if(payload.params.name==='p1_system'&&toolAction==='speak'&&
         Object.keys(omitToolExecutionEnvelope(payload.params.arguments)).some(key=>!['action','text','proof'].includes(key)))throw Error('Closed native acknowledgement required');
      // Generated reply fields are authoritative; an additional key list drifts
      // from attachments and metadata. Keep evidence ownership separate below.
      if(payload.params.name==='p1_todo'&&toolAction==='mark_done'||
         payload.params.name==='p1_system'&&toolAction==='respond_to_user'){
        const proof=payload.params.arguments.proof;
        // Completion may reference this chat's assets or an owned source execution,
        // never turn a caller-selected raw filesystem path into public evidence.
        if(proof?.filePath!==undefined)throw Error('Scoped native completion evidence required');
        const prefix='/session-assets/'+encodeURIComponent(receipt.employeeId)+'/'+encodeURIComponent(sessionId)+'/';
        const assertScopedCompletionAsset=(reference:unknown)=>{
          if(typeof reference!=='string'||!reference.startsWith(prefix)||/[?#]/.test(reference))throw Error('Scoped native completion evidence required');
          try{
            const asset=parseSessionAssetReference(reference);
            if(asset.employeeId!==receipt.employeeId||asset.sessionId!==sessionId||asset.query.path!==undefined)
              throw Error('Scoped native completion evidence required');
          }catch{throw Error('Scoped native completion evidence required');}
        };
        for(const key of ['assetUri','imageAssetUri','thumbnailAssetUri'])if(proof?.[key]!==undefined)
          assertScopedCompletionAsset(proof[key]);
        if(payload.params.name==='p1_system'&&toolAction==='respond_to_user'){
          for(const attachment of payload.params.arguments.attachments??[]){
            const url=typeof attachment.url==='string'?attachment.url.trim():'';
            if(attachment.path!==undefined||/^file:/i.test(url))throw Error('Scoped native completion evidence required');
            if(url.startsWith('/session-assets/'))assertScopedCompletionAsset(url);
          }
        }
      }
    }

    if(!managed&&!nativeCustomerControl&&!nativeSettingsControl&&!localDeviceMetrics&&payload.params.name==='p1_system' &&
       (toolAction!=='host_vm_control'||!validateGeneratedToolInput(payload.params.name,payload.params.arguments).ok))
      throw Error('Canonical original host VM action required');
    const scopedResultRead=!!(managed||nativeCustomerControl)&&payload.params.name==='p1_system'&&
      (toolAction==='view_tool_result'||toolAction==='wait');
    const scopedCompletionProof=!!(managed||nativeCustomerControl)&&payload.params.name==='p1_todo'&&toolAction==='mark_done';
    if(scopedResultRead&&!validateGeneratedToolInput(payload.params.name,payload.params.arguments).ok)throw Error('Canonical tool result input required');
    if(scopedCompletionProof&&!validateGeneratedToolInput(payload.params.name,payload.params.arguments).ok)throw Error('Canonical tool result input required');
    aideEvidenceRead=!!managed&&payload.params.name==='p1_task';
    if(managed&&['p1_task','p1_chat','p1_approvals'].includes(payload.params.name)){
      if(['workspaceId','workspace_id','defaultWorkspaceId','default_workspace_id','_defaultWorkspaceId','strict_workspace_scope'].some(key=>Object.prototype.hasOwnProperty.call(payload.params.arguments,key))||
         !validateGeneratedToolInput(payload.params.name,payload.params.arguments).ok)throw Error('Canonical managed tool action required');
    }
    // Metrics disclose this authenticated device only; synthetic MCP readiness has no chat.
    // Every other tool retains canonical persisted session/task scope below.
    deviceMetrics=!!(managed||localDeviceMetrics)&&payload.params.name==='p1_system'&&toolAction==='computer_metrics';
    if(managed&&payload.params.name==='p1_task'&&payload.params.arguments.employee_id!==undefined){
      const team=await getManagedWorkspaceDeviceAssignments(storage,managed.workspaceId,deviceId);
      const sender=team.find(entry=>entry.primaryLaptopDeviceId===deviceId&&entry.employeeId===managed.employeeId);
      const recipient=team.find(entry=>entry.employeeId===payload.params.arguments.employee_id);
      if(!sender||!recipient)throw Error('Authenticated teammate task target required');
      if(recipient.primaryLaptopDeviceId!==deviceId)delegatedTeamSnapshot=JSON.stringify(team);
    }
    if(!managed&&payload.params.name==='p1_task' && !['create','update','delete','clone','list','get','run','pause_until','resume','cancel','continue','list_runs','get_run','get_active_count','list_pending_approvals','approve_pending_tool','reject_pending_tool','create_ephemeral_browser_link_task','create_ephemeral_native_link_task','create_ephemeral_play_music_task','create_ephemeral_play_video_task'].includes(toolAction))throw Error('This task action needs additional native scope implementation');
    if(!managed&&payload.params.name==='p1_chat' && (!['send_message','queue_message','view','set_agent_mode','set_voice_mode','set_provider_settings','get','rename','delete'].includes(toolAction) || payload.params.arguments.employee_id!==receipt.employeeId))throw Error('Original scoped chat action required');
    if(!managed&&payload.params.name==='p1_approvals' && typeof payload.params.arguments.sessionId!=='string')throw Error('Original approval chat required');
    for(const [name,allowed]of Object.entries({context:['sessionId','employeeId','userHidden'],_meta:['sessionId','conversationSessionId','stream','source','persistExecution','terminalSessionId',...(managed||nativeCustomerControl||nativeSettingsControl||originalHostVmControl?['userId','sessionPath','conversationSessionPath','useDesktopApprovals','requestedToolExecutionId']:[])]})){
      const value=payload[name];if(value!==undefined&&(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!allowed.includes(key))))throw Error('Closed native tool context required');
    }
    if(managed||nativeCustomerControl||nativeSettingsControl||originalHostVmControl){
      const meta=payload._meta??{};
      // These are existing harness audit/transport hints, never identity or approval grants.
      if(meta.userId!==undefined&&(typeof meta.userId!=='string'||meta.userId.length>256))throw Error('Bounded harness audit label required');
      if(meta.useDesktopApprovals!==undefined&&typeof meta.useDesktopApprovals!=='boolean')throw Error('Boolean approval hint required');
      if(meta.requestedToolExecutionId!==undefined&&(typeof meta.requestedToolExecutionId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(meta.requestedToolExecutionId)))throw Error('Bounded execution receipt required');
      for(const [key,idKey]of [['sessionPath','sessionId'],['conversationSessionPath','conversationSessionId']]){
        if(meta[key]===undefined)continue;
        const sessionId=meta[idKey]??payload.context?.sessionId;
        if(typeof meta[key]!=='string'||meta[key].length>4096||!path.isAbsolute(meta[key])||typeof sessionId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(sessionId))throw Error('Bound harness session path required');
        harnessPaths.push({value:meta[key],allowed:[employeeStoragePath(storageRoot, receipt.employeeId, 'sessions', sessionId),...(deviceMetrics?[]:[path.join(storageRoot,'sessions',sessionId)])]});
      }
    }
    let nodes=0;
    const visit=(value:unknown,depth:number,transportContext=false)=>{
      if(++nodes>2000||depth>12)throw Error('Bounded native tool input required');
      if(!value||typeof value!=='object')return;
      for(const [key,item]of Object.entries(value)){
        if(['employeeId','employee_id','target_employee_id'].includes(key)&&item!==receipt.employeeId)throw Error('Original tool agent required');
        if(['workspaceId','workspace_id'].includes(key)&&item!==managed?.workspaceId)throw Error('Original tool workspace required');
        if(['deviceId','device_id','registeredDeviceId'].includes(key)&&!registeredDeviceAllowed(item))throw Error('Original tool device required');
        if(['sessionId','session_id','conversationSessionId'].includes(key)&&item!==undefined){
          if(transportContext&&item==='hidden')continue;
          if(typeof item!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(item))throw Error('Stored tool chat required');if(!deviceMetrics&&(!delegatedTeamSnapshot||transportContext))sessions.add(item);
          if(transportContext&&!deviceMetrics)transportSessions.add(item);
        }
        if(['toolExecutionId','tool_execution_id'].includes(key)&&item!==undefined){
          if(typeof item!=='string'||!item)throw Error('Stored execution identity required');
          // The two canonical actions spell their execution selector differently.
          // Normalize only after schema admission; neither selector grants ownership.
          if(scopedResultRead&&value===payload.params.arguments&&
             key===(toolAction==='wait'?'tool_execution_id':'toolExecutionId'))toolResultReads.add(item);
          else if(scopedCompletionProof&&value===payload.params.arguments.proof&&key==='toolExecutionId'){
            toolResultReads.add(item);completionProofReads.add(item);
          }
          else if(!delegatedTeamSnapshot||transportContext)approvals.add(item);
        }
        if(['taskId','task_id','project_id','parent_task_id','clone_from'].includes(key)&&item!==undefined){
          if(typeof item!=='string'||!item)throw Error('Stored task required');
          // Recipient task IDs are authorized by the existing signed employee-task boundary,
          // not looked up as local tasks. The caller's persisted chat remains required.
          if(item!=='unassigned'&&(!delegatedTeamSnapshot||transportContext))tasks.add(item);
        }
        if(item&&typeof item==='object')visit(item,depth+1,transportContext);
      }
    };
    visit(payload.params.arguments,0);visit(payload.context,0,true);visit(payload._meta,0,true);
  }
  if(operationId==='providerStreamPublic' && req.body && Object.keys(req.body).some(key=>!['employeeId','query','message','sessionId','voiceMode','attachments','queuedMessageId'].includes(key)))throw Error('Unknown native chat input');
  if(operationId==='activeChatsStream' && req.query.tasksOnly!==undefined)throw Error('Task stream requires separate canonical task scope');
  if(operationId==='providerStreamPublic' && !sources.some(source=>source.employeeId===receipt.employeeId))throw Error('Configured guest agent required');
  if(operationId==='initSession' && !sources.some(source=>source.employeeId===receipt.employeeId))throw Error('Configured guest agent required');
  // Request-local binding established only from an admitted original pending
  // record. Consuming that business record does not revoke this request's scope.
  // A new request has no binding and must still find the original pending record.
  const decisionScopes=new Map<string,{sessionId:string;requestedAt:string}>();
  const isDecisionRequest=operationId==='approveToolPublic'||operationId==='rejectToolPublic';
  const check=async()=>{
    await assertNativeCustomerControl?.();
    await assertOwnedTodoCancellation?.();
    await assertOwnedNativeFocus?.();
    await phones?.scope.assertCurrent();
    if(!hasValidLocalSdkHttpAuthorization(req.headers)||getLocalSessionDeviceId()!==deviceId)throw Error('Guest SDK custody changed');
    if(fs.realpathSync(storage.userDataPath)!==storageRoot||harnessPaths.some(binding=>!binding.allowed.includes(fs.realpathSync(binding.value))))throw Error('Harness session path custody changed');
    if(delegatedTeamSnapshot&&(!managed||JSON.stringify(await getManagedWorkspaceDeviceAssignments(storage,managed.workspaceId,deviceId))!==delegatedTeamSnapshot))throw Error('Authenticated teammate scope changed');
    const current=local?await storage.get('customer-local-guest-configuration-v1','agent'):installed
      ?await container.resolve(EmployeeManagementService).getInstalledEmployeeScope(deviceId)
      :await resolveKeyBoundEmployeeScope(storage,deviceId);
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
      if(sessionId===desktopSessionId&&(nativeConnect||nativeRtc)||nativeDesktopPresentation&&sessionId===params.sessionId)continue;
      assertCanonicalChatScope({userDataPath:storage.userDataPath,sessionId,
        authorizedEmployeeId:receipt.employeeId,requirePersistedScope:true,authorizedDeviceId:getLocalSessionDeviceId()});
    }
    if(managed&&(tasks.size>0||req.body?.params?.name==='p1_task'||
       operationId==='approveToolPublic'||operationId==='rejectToolPublic')){
      // Authorization may inspect installed code; it must not hydrate/download
      // packages or couple unrelated desktop/chat reads to the task catalogue.
      const snapshot=await getManagedResourcesSnapshot(storage,{readOnly:true});
      managedTaskIds=new Set(snapshot.tasks.filter(entry=>
        entry.source.workspaceId===managed.workspaceId&&
        getTaskDefinitionEmployeeId(entry.task)===receipt.employeeId).map(entry=>entry.id));
    }
    if(managedCustomTool){
      const sessionId=[...transportSessions][0];
      if(!managed||transportSessions.size!==1||sessions.size!==1||!sessions.has(sessionId))throw Error('Original custom tool chat required');
      await assertManagedCustomToolScope({storage,employeeId:receipt.employeeId,deviceId,
        workspaceId:managed.workspaceId,sessionId,toolId:managedCustomTool.id,args:managedCustomTool.args});
    }
    for(const id of toolResultReads){
      // The transport's one persisted chat remains the authority; a result selector
      // cannot choose a different chat or grant access by an execution ID alone.
      const callerSessionId=[...transportSessions][0];
      const sessionId=completionProofReads.has(id) ? callerSessionId :
        req.body.params.arguments.sessionId ?? callerSessionId;
      if((!managed&&!assertNativeCustomerControl)||transportSessions.size!==1||!sessions.has(callerSessionId)||!sessions.has(sessionId)||
          [...sessions].some(value=>value!==callerSessionId&&value!==sessionId))throw Error('Original tool result chat required');
      if(sessionId!==callerSessionId){
        if(!managed)throw Error('Original native tool result chat required');
        // Only the controller-bound reviewer may read its exact producer's
        // original receipts. A selected session/agent ID never grants that link.
        const service=container.resolve(TaskService);
        const reviewer=await service.resolveTaskBySessionId(callerSessionId);
        const evidence=reviewer&&await readCustomerGuestAideEvidence({storage,task:reviewer,
          employeeId:receipt.employeeId,deviceId,
          readRoot:taskId=>service.getTaskForLifecycle(taskId),canReadRoot:canReadTask});
        if(!evidence||evidence.sessionId!==callerSessionId||evidence.producerSessionId!==sessionId)
          throw Error('Original tool result chat required');
      }
      if(!isOwnedToolResult({userDataPath:storageRoot,employeeId:receipt.employeeId,
        sessionId,deviceId,workspaceId:managed?.workspaceId,toolExecutionId:id,
        requireUniqueMatch:req.body.params.arguments.action==='wait'})){
        if(completionProofReads.has(id))throw Error('Original completion proof required');
        approvals.add(id);
      }
    }
    if(['startRemoteCamera','uploadRemoteCameraFrame','stopRemoteCamera'].includes(operationId)){
      if(typeof req.body?.streamId!=='string'||!params.sessionId)throw Error('Original camera stream required');
      const camera=container.resolve(RemoteCameraService).getStream(req.body.streamId);
      if(!camera||camera.employeeId!==receipt.employeeId||camera.sessionId!==params.sessionId)throw Error('Stored camera scope denied');
    }
    for(const taskId of tasks){
      const task=await container.resolve(TaskService).getTask(taskId);
      if(task&&aideEvidenceRead&&task.source==='aide-experiment'){
        const evidence=await readCustomerGuestAideEvidence({storage,task,
          employeeId:receipt.employeeId,deviceId,
          ...(req.body.params.arguments.action==='get_run'?{requestedRunId:req.body.params.arguments.runId}:{}),
          readRoot:id=>container.resolve(TaskService).getTaskForLifecycle(id),canReadRoot:canReadTask});
        if(evidence)aideEvidence.set(taskId,evidence);else aideEvidence.delete(taskId);
      }
      if(!task||!canReadTask(task))throw Error('Stored task owner denied');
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
          rtc.target?.workspaceId && rtc.target.workspaceId!==inventoryPartition))throw Error('Stored signaling scope denied');
      const target=req.body?.target;
      if(target && (!rtc || target.streamId!==rtc.streamId || target.streamType!==rtc.target?.streamType ||
          target.registeredDeviceId!==rtc.target?.registeredDeviceId))throw Error('Original stream tuple required');
    }
    if(JSON.stringify(readCustomerGuestLocalOwner())!==JSON.stringify(owner))throw Error('Guest owner changed');
  };
  await check();
  bindCustomerGuestConsoleReceipt(req,{employeeId:receipt.employeeId,deviceId,...(managed?{workspaceId:managed.workspaceId}:{}),assertCurrent:check,
    canReadTask,
    canReadSession:(sessionId:string,employeeId:string)=>{
      if(employeeId!==receipt.employeeId)return false;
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
