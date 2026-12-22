import { Router, type Request, type Response } from 'express';
import { isSourceDevelopmentSdkOperator } from '../../source-development-sdk-operator';
import { isAuthenticatedLocalSdkRequest, hasValidLocalSdkHttpAuthorization } from '../services/sdk/local-sdk-authorization';
import { container } from 'tsyringe';
import { customerGuestConsoleReceipt } from '../services/sdk/customer-guest-console-principal';
import { PausedToolService, type PendingApprovalEntry } from '../runtime/desktop-approvals';
import { EmployeeManagementService } from '../services/agent/employee-management-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { SystemSettingsService } from '../services/system-settings-service';
import { TaskService } from '../services/task/task-service';
import { wasSessionUserCancelled } from '../services/chat/chat-orchestrator-service';
import { readSessionTerminalReason } from '../runtime/desktop-conversation-lifecycle';
import { PendingUserMessageService } from '../services/chat/pending-user-message-service';
import { readSessionConfig } from '../services/chat/chat-history-service';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { isSavedCredentialApproval, SAVED_CREDENTIAL_APPROVAL_REFUSAL } from '../services/agent/saved-credential-approval';
import { requireBiometricToolApproval } from '../services/tool/first-party-providers/system/tools/biometric-approval';

/** The enrolled source operator may answer an existing native question, never approve a tool. */
async function answerSourceOperatorQuestion(req: Request, res: Response, action: 'approve' | 'reject'): Promise<boolean> {
 if (!isAuthenticatedLocalSdkRequest(req) || !hasValidLocalSdkHttpAuthorization(req.headers)) return false;
 const storage = container.resolve<FileStorageManager>('StorageManager');
 if (!isSourceDevelopmentSdkOperator(req, storage.userDataPath)) return false;
 try {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key => !['employeeId', 'targetSessionId', 'reason', 'userInputAnswers'].includes(key)) ||
      typeof body.employeeId !== 'string' || typeof body.targetSessionId !== 'string' ||
      body.reason !== undefined && (typeof body.reason !== 'string' || body.reason.length > 4096))
    throw Error('Exact native question answer required');
  const paused = container.resolve<PausedToolService>('PausedToolService');
  await paused.ensureStorageLoaded();
  const original = paused.getPendingApproval(req.params.toolExecutionId);
  if (!original?.userInputRequest) throw Error('Original native question unavailable');
  const validate = (entry: PendingApprovalEntry) => {
   if (entry !== original || entry.status !== 'pending' || entry.id !== req.params.toolExecutionId ||
       entry.employeeId !== body.employeeId || entry.sessionId !== body.targetSessionId ||
       entry.requestedAt !== original.requestedAt || !entry.userInputRequest ||
       !paused.hasExecutionOwner(entry.id) || !isAuthenticatedLocalSdkRequest(req) ||
       !hasValidLocalSdkHttpAuthorization(req.headers) ||
       !isSourceDevelopmentSdkOperator(req, storage.userDataPath)) throw Error('Original native question unavailable');
   if (wasSessionUserCancelled(body.targetSessionId) ||
       readSessionTerminalReason(body.targetSessionId, body.employeeId) !== null)
     throw Error('Stopped chat cannot be resumed by an answer');
  };
  const assertScope = async (entry: PendingApprovalEntry) => {
   validate(entry);
   const config = readSessionConfig(resolveSessionPath(storage, {sessionId: body.targetSessionId, employeeId: body.employeeId}));
   if (config?.taskId) {
    const task = await container.resolve(TaskService).getTask(config.taskId);
    if (!task || task.status !== 'active') throw Error('Held task cannot be resumed by an answer');
   }
   validate(entry);
  };
  const guard = async () => { const entry = paused.getPendingApproval(original.id);
   if (!entry) throw Error('Original native question unavailable'); await assertScope(entry); };
  await guard();
  const management = container.resolve<EmployeeManagementService>('EmployeeManagementService');
  if (action === 'approve') {
   const result = await management.approvePendingTool(original.employeeId, original.id, undefined,
    {validate, beforeDecision: assertScope}, guard, body.userInputAnswers);
   res.json({success: result.isError !== true});
  } else {
   await management.rejectPendingTool(original.employeeId, original.id, body.reason, {decisionGuard: guard});
   res.json({success: true});
  }
 } catch { res.status(403).json({success: false, error: 'Original native question answer is unavailable or invalid'}); }
 return true;
}

/** Mount on the local API only, after runtimeApiAuthorization. Remote encrypted routes stay separate. */
export function createCustomerGuestConsoleRouter(){
 const router=Router();
 for(const action of ['approve','reject'] as const)router.post(`/tools/approval/:toolExecutionId/${action}`,async(req,res,next)=>{
  const principal=customerGuestConsoleReceipt(req);if(!principal){if(await answerSourceOperatorQuestion(req,res,action))return;next();return;}
  try{
   const body=req.body;
   if(!principal||!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!['employeeId','targetSessionId','reason','manualActionId','userInputAnswers'].includes(key))||
      body.employeeId!==principal.employeeId||typeof body.targetSessionId!=='string'||typeof req.params.toolExecutionId!=='string'||
      body.reason!==undefined&&(typeof body.reason!=='string'||body.reason.length>4096)||
      body.manualActionId!==undefined&&(typeof body.manualActionId!=='string'||body.manualActionId.length>256)||action==='reject'&&body.manualActionId!==undefined)throw Error('Exact native decision required');
   const paused=container.resolve(PausedToolService);await paused.ensureStorageLoaded();
   await paused.rehydratePendingApprovalsForSession(body.targetSessionId,principal.employeeId);
   const original=paused.getPendingApproval(req.params.toolExecutionId);
   if(!original)throw Error('Original pending approval unavailable');
   const storage=container.resolve<FileStorageManager>('StorageManager');
   const validate=(entry:PendingApprovalEntry)=>{
    if(entry.id!==original.id||entry.employeeId!==principal.employeeId||entry.sessionId!==body.targetSessionId||entry.requestedAt!==original.requestedAt||entry.pausedType!==original.pausedType||entry.status!=='pending')throw Error('Pending request changed');
    // A live, same-chat send can follow a completed turn. Its request time may
    // supersede only the previous completion; stops and cancellations still win.
    const continuationStartedAt = action === 'approve' && !entry.userInputRequest &&
      entry.toolName === 'p1_chat' && entry.arguments.action === 'send_message' &&
      entry.arguments.session_id === body.targetSessionId && entry.arguments.employee_id === principal.employeeId &&
      paused.hasExecutionOwner(entry.id) ? Date.parse(entry.requestedAt) : undefined;
    if(!principal.canReadSession(body.targetSessionId,principal.employeeId)||wasSessionUserCancelled(body.targetSessionId)||readSessionTerminalReason(body.targetSessionId,principal.employeeId,undefined,continuationStartedAt)!==null)throw Error('Stopped chat cannot be resumed by approval');
   };
   const assertScope=async(entry:PendingApprovalEntry)=>{
    await principal.assertCurrent();validate(entry);
    const config=readSessionConfig(resolveSessionPath(storage,{sessionId:body.targetSessionId,employeeId:principal.employeeId}));
    if(config?.taskId){const task=await container.resolve(TaskService).getTask(config.taskId);if(!task||task.status!=='active'||!principal.canReadTask(task))throw Error('Held task cannot be resumed by approval');}
    await principal.assertCurrent();validate(entry);
   };
   const guard=async()=>{
    const entry=paused.getPendingApproval(original.id);if(!entry)throw Error('Pending request resolved');
    await assertScope(entry);
    const current=paused.getPendingApproval(original.id);if(!current)throw Error('Pending request resolved');validate(current);
   };
   await guard();
   // On an installed Desktop this credential is also readable by the agent's own
   // shell, so it cannot stand in for the person. The customer guest console is
   // operated by its owner and keeps its confirmation below.
   if(action==='approve'&&!original.userInputRequest&&process.env.AGLIT_LOCAL_GUEST!=='1'&&isSavedCredentialApproval(original)){
    console.warn('[NativeConsoleApproval] Decision denied',{action,reason:'saved_credential_requires_person',status:403,
     toolExecutionId:original.id,employeeId:principal.employeeId,sessionId:original.sessionId,toolName:original.toolName});
    return res.status(403).json({success:false,error:SAVED_CREDENTIAL_APPROVAL_REFUSAL});
   }
   if(action==='approve'&&!original.userInputRequest){
    const admission=await requireBiometricToolApproval({cacheKey:`native-console:${principal.deviceId}:${original.id}`,reason:'Approve this mini computer action',systemSettingsService:container.resolve(SystemSettingsService)});
    if(!admission.success)return res.status(403).json({success:false,error:'Native approval confirmation required'});
   }
   await guard();const management=container.resolve(EmployeeManagementService);
   if(action==='approve'){
    const result=await management.approvePendingTool(principal.employeeId,original.id,body.manualActionId,
      // After durable consumption there is no pending-map entry. Recheck live
      // principal/task/stop scope without requiring the consumed entry to reappear.
      {validate,beforeDecision:assertScope},guard,body.userInputAnswers);
    return res.json({success:result.isError!==true,...(result.isError?{error:'Approved action did not complete successfully'}:{})});
   }
   await management.rejectPendingTool(principal.employeeId,original.id,body.reason,{decisionGuard:guard});
   return res.json({success:true});
  }catch(error){
   const knownReasons=['Exact native decision required','Original pending approval unavailable','Pending request changed','Stopped chat cannot be resumed by approval','Pending request resolved','Held task cannot be resumed by approval','Manager decision requires the original approval execution record.','ToolsProviderService is not initialized'];
   const reason=error instanceof Error&&knownReasons.includes(error.message)?error.message:'internal_decision_error';
   const location=error instanceof Error?/main\.js:(\d+):(\d+)/.exec(error.stack??''):null;
   console.warn('[NativeConsoleApproval] Decision denied',{action,reason,
    ...(location?{sourceLine:Number(location[1]),sourceColumn:Number(location[2])}:{})});
   return res.status(403).json({success:false,error:'Original native approval scope is unavailable or held'});
  }
 });
 router.get('/chats/:sessionId/queue',async(req,res,next)=>{
  const principal=customerGuestConsoleReceipt(req);if(!principal){next();return;}
  try{
   if(!principal.canReadSession(req.params.sessionId,principal.employeeId))throw Error();
   await principal.assertCurrent();const paused=container.resolve(PausedToolService);await paused.ensureStorageLoaded();
   await paused.rehydratePendingApprovalsForSession(req.params.sessionId,principal.employeeId);
   const pendingApprovals=paused.listPendingApprovalsForSession(req.params.sessionId).filter(entry=>entry.employeeId===principal.employeeId);
   const pendingMessages=container.resolve(PendingUserMessageService).peekNativeUserEntries(req.params.sessionId).map(entry=>({message:entry.displayMessage??entry.message,...(entry.queuedAt!==undefined?{queuedAt:entry.queuedAt}:{})}));
   await principal.assertCurrent();return res.json({pendingMessages,pendingApprovals});
  }catch{return res.status(403).json({error:'Original native chat scope required'});}
 });
 return router;
}
