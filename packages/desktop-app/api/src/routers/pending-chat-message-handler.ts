import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { FollowUpNotDeliveredError } from '../services/chat/follow-up-delivery';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import type { ToolExecutionContext } from '../services/tool/tool-provider-types';
import type { CallToolResult } from '@aglit-ai/types';
import type { ChatMessageAcceptanceReceipt } from '@aglit-ai/types/generated/runtime-api-types';
import { customerGuestConsoleReceipt } from '../services/sdk/customer-guest-console-principal';
import { isAuthenticatedLocalSdkRequest } from '../services/sdk/local-sdk-authorization';
import { createVerifiedChatSenderReceipt } from '../services/chat/verified-chat-sender';
import { containsReservedAttribution } from '@aglit-ai/runtime-api/provider/prompt';
import type { SignedChatSenderEvent } from '@aglit-ai/crypto/chat-sender-proof';
import type { TaskContinuationSender } from '../services/chat/task-continuation-sender';

export type VerifyChatSender = (input: {
  request: Request;
  proof: unknown;
  employeeId: string;
  sessionId: string;
  clientMessageId: string;
  message: string;
}) => Promise<{ email: string; userName?: string; deviceName: string } | null>;

/** The composer uses the canonical chat controller, without granting its AI tool. */
export function createPendingChatMessageHandler(deps: {
  decrypt: (req: Request, res: Response) => boolean;
  resolveEmployeeId: (
    sessionId: string,
    explicitEmployeeId?: string
  ) => string | null;
  resolveTaskAddress?: (address: string, employee: string | undefined, request: Request,
    existing: string | null) => Promise<{ taskId: string; employeeId: string } | null>;
  executeTool: (
    toolId: string,
    args: Record<string, unknown>,
    context: ToolExecutionContext
  ) => Promise<CallToolResult>;
  resumePausedSession: (sessionId: string) => { resumed: boolean };
  continueTaskChat?: (input: {
    employeeId: string;
    sessionId: string;
    message: string;
    clientMessageId: string;
    userMetadata: NonNullable<TaskContinuationSender['userMetadata']>;
  }, request: Request) => Promise<'not_task' | 'unavailable' | 'queued' | 'resumed'>;
  verifyChatSender?: VerifyChatSender;
  signLocalSender?: (input: Omit<Parameters<VerifyChatSender>[0], 'proof'>) => Promise<SignedChatSenderEvent | null>;
  admitVerifiedFollowUp?: (input: {
    employeeId: string;
    sessionId: string;
    messageId: string;
    message: string;
    senderReceipt: object;
    assertCurrent?: () => Promise<void>;
  }) => Promise<'accepted' | 'duplicate' | 'conflict' | 'unavailable'>;
}) {
  return async (req: Request, res: Response) => {
    if (!deps.decrypt(req, res)) return;
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        Object.keys(body).some(key => !['message','employeeId','clientMessageId','completionMode','sourceSessionId'].includes(key) &&
          !(key === 'senderProof' && deps.verifyChatSender) &&
          !(key === 'senderProofMode' && deps.signLocalSender && deps.verifyChatSender)) ||
        Object.prototype.hasOwnProperty.call(body, 'senderProofMode') &&
          body.senderProofMode !== 'local' && body.senderProofMode !== 'prefer-local' ||
        body.employeeId !== undefined && (typeof body.employeeId !== 'string' || !body.employeeId.trim()) ||
        body.clientMessageId !== undefined && (typeof body.clientMessageId !== 'string' ||
          !body.clientMessageId.trim() || body.clientMessageId.length > 256 || /[\r\n]/.test(body.clientMessageId)) ||
        body.completionMode !== undefined && !['queued','finalized'].includes(body.completionMode)) {
      return res.status(400).json({ error: 'Closed chat message input required' });
    }
    if (body.sourceSessionId !== undefined && (!isAuthenticatedLocalSdkRequest(req) ||
        typeof body.sourceSessionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(body.sourceSessionId))) {
      return res.status(400).json({ error: 'Authenticated CLI source session required' });
    }
    const remoteReq = req as RemoteAccessRequest;
    const sessionId =
      typeof req.params.sessionId === 'string'
        ? req.params.sessionId.trim()
        : '';
    const message =
      typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!sessionId || !message) {
      return res
        .status(400)
        .json({
          error: !sessionId ? 'Missing sessionId' : 'Missing or empty message',
        });
    }
    const explicitEmployeeId = [
      req.body?.employeeId,
      req.query?.employeeId,
      remoteReq.employeeId,
    ].find((value) => typeof value === 'string' && value.trim()) as
      | string
      | undefined;
    const existing = deps.resolveEmployeeId(sessionId, explicitEmployeeId?.trim());
    const task = await deps.resolveTaskAddress?.(sessionId, explicitEmployeeId?.trim(), req, existing);
    const employeeId = task?.employeeId ?? existing;
    if (!employeeId)
      return res.status(400).json({ error: 'Unknown chat session' });
    // Identity comes only from the authenticated middleware, never the request body.
    const userEmail =
      remoteReq.remoteUser?.email ??
      (req as Request & { userEmail?: string }).userEmail;
    try {
      const localScope = customerGuestConsoleReceipt(req);
      await localScope?.assertCurrent();
      const requestId = body.clientMessageId ?? randomUUID();
      const hasSenderProof = Object.prototype.hasOwnProperty.call(body, 'senderProof');
      const requireLocalProof = body.senderProofMode === 'local';
      const requestLocalProof = requireLocalProof || body.senderProofMode === 'prefer-local';
      if (requestLocalProof && (hasSenderProof || !isAuthenticatedLocalSdkRequest(req) ||
          requireLocalProof && !localScope)) {
        return res.status(403).json({ error: 'Local SDK chat admission required for a local sender proof' });
      }
      const signLocally = requestLocalProof && Boolean(localScope);
      const wantsProof = hasSenderProof || signLocally;
      if (wantsProof && (body.completionMode === 'finalized' || !deps.admitVerifiedFollowUp)) {
        return res.status(409).json({ error: 'Verified chat admission is unavailable for this send' });
      }
      if (wantsProof && (typeof body.clientMessageId !== 'string' ||
          body.clientMessageId.trim() !== body.clientMessageId || /[\u0000-\u001f\u007f]/.test(body.clientMessageId))) {
        return res.status(400).json({ error: 'Canonical clientMessageId required for signed messages' });
      }
      const target = { request: req, employeeId, sessionId, clientMessageId: requestId, message };
      const proof = signLocally ? await deps.signLocalSender?.(target) : body.senderProof;
      const signedRequest = hasSenderProof || requireLocalProof || proof != null;
      if (signedRequest && containsReservedAttribution(message)) {
        return res.status(400).json({ error: 'Reserved attribution is not valid message content' });
      }
      const verifiedSender = deps.verifyChatSender && signedRequest
        ? await deps.verifyChatSender({ ...target, proof })
        : null;
      const verifiedSenderReceipt = verifiedSender && createVerifiedChatSenderReceipt({
        ...verifiedSender, employeeId, sessionId, clientMessageId: requestId, message,
      });
      if (signedRequest && !verifiedSenderReceipt) {
        return res.status(403).json({ error: 'Chat sender proof could not be verified' });
      }
      const completionMode = body.completionMode ?? 'queued';
      const action = body.completionMode === undefined ? 'queue_message' : 'send_message';
      if (task && verifiedSenderReceipt) {
        return res.status(409).json({ error: 'Signed chat delivery requires the original session' });
      }
      if (task) {
        const result = await deps.executeTool('p1_chat', {
          action, employee_id: employeeId, task_id: task.taskId, message,
          client_message_id: requestId, focus: false,
          ...(action === 'queue_message' ? { resume_inactive_session: true } : { completion_mode: completionMode }),
        }, {
          id: requestId, employeeId, sessionId,
          metadata: {
            userInitiated: true, queuedComposerFollowUp: action === 'queue_message',
            ...(isAuthenticatedLocalSdkRequest(req)
              ? { localSdkOperator: true, ...(body.sourceSessionId ? { cliSourceSessionId: body.sourceSessionId } : {}) }
              : {}),
            ...(userEmail ? { remoteAuth: { userEmail } } : {}),
          },
        });
        if (result.isError) return res.status(409).json({ error: 'Task did not accept this message' });
        const savedForFirstRun = result._meta?.savedForFirstRun === true;
        const receipt: ChatMessageAcceptanceReceipt = { requestId, employeeId, sessionId, action, completionMode };
        return res.json({ success: true, sessionId, queued: true, resumed: false, receipt,
          ...(savedForFirstRun ? { savedForFirstRun, message: 'Saved for the first run.' } : {}) });
      }
      if (verifiedSenderReceipt) {
        if (completionMode !== 'queued' || !deps.admitVerifiedFollowUp) {
          return res.status(409).json({ error: 'Verified chat admission is unavailable for this send' });
        }
        const admission = await deps.admitVerifiedFollowUp({
          employeeId, sessionId, messageId: requestId, message, senderReceipt: verifiedSenderReceipt,
          assertCurrent: localScope ? async () => { await localScope.assertCurrent(); } : undefined,
        });
        if (admission === 'conflict' || admission === 'unavailable') {
          return res.status(409).json({ error: admission === 'conflict'
            ? 'Client message ID already binds different verified input'
            : 'Verified chat admission is unavailable for this send' });
        }
        await localScope?.assertCurrent();
        const receipt: ChatMessageAcceptanceReceipt = { requestId, employeeId, sessionId, action, completionMode };
        return res.json({ success: true, sessionId, queued: true, resumed: false, receipt });
      }
      if (action === 'queue_message' && deps.continueTaskChat) {
        const delivery = await deps.continueTaskChat({
          employeeId,
          sessionId,
          message,
          clientMessageId: requestId,
          userMetadata: {
            userInitiated: true,
            ...(localScope && isAuthenticatedLocalSdkRequest(req) ? { localSdkOperator: true } : {}),
            ...(userEmail ? { remoteAuth: { userEmail } } : {}),
          },
        }, req);
        if (delivery === 'unavailable') return res.status(409).json({ error: 'Task run cannot accept this chat reply' });
        if (delivery !== 'not_task') {
          await localScope?.assertCurrent();
          const receipt: ChatMessageAcceptanceReceipt = { requestId, employeeId, sessionId, action, completionMode };
          return res.json({ success: true, sessionId, queued: true, resumed: delivery === 'resumed', receipt });
        }
      }
      const result = await deps.executeTool(
        'p1_chat',
        {
          action,
          employee_id: employeeId,
          // Consolidated middleware already admitted this persisted chat. The
          // controller initializes its first turn in place, or continues it.
          ...(action === 'queue_message' ? { session_id: sessionId, resume_inactive_session: true }
            : { create_session_id: sessionId, completion_mode: completionMode }),
          message,
          client_message_id: requestId,
          focus: false,
        },
        {
          id: requestId,
          employeeId,
          sessionId,
          metadata: {
            userInitiated: true,
            // Task continuations above need a delivery result. Ordinary queued
            // composer sends only need confirmation of durable acceptance.
            queuedComposerFollowUp: action === 'queue_message',
            ...(isAuthenticatedLocalSdkRequest(req)
              ? { localSdkOperator: true, ...(body.sourceSessionId ? { cliSourceSessionId: body.sourceSessionId } : {}) }
              : {}),
            ...(userEmail ? { remoteAuth: { userEmail } } : {}),
          },
        }
      );
      if (result.isError) {
        return res
          .status(400)
          .json({ error: 'Chat did not accept the pending message' });
      }
      await localScope?.assertCurrent();
      const meta = result._meta ?? {};
      if (meta.employeeId !== undefined && meta.employeeId !== employeeId ||
          meta.sessionId !== undefined && meta.sessionId !== sessionId)
        throw new Error('Original chat receipt differs');
      const receipt: ChatMessageAcceptanceReceipt = { requestId, employeeId, sessionId, action, completionMode };
      for (const key of ['provider', 'finalMessage', 'finalMessageSource'] as const) {
        const value = meta[key];
        if (value === undefined) continue;
        const maximum = key === 'finalMessage' ? 65536 : 100;
        if (typeof value !== 'string' || value.length > maximum)
          throw new Error('Bounded actual chat receipt required');
        Object.assign(receipt, { [key]: value });
      }
      for (const key of ['awaitFinalMessage','awaitFinalMessageTimedOut',
        'awaitFinalMessageBlockedByUnresolvedTodos'] as const) {
        if (meta[key] === undefined) continue;
        if (typeof meta[key] !== 'boolean') throw new Error('Actual chat receipt required');
        Object.assign(receipt, { [key]: meta[key] });
      }
      const resumed = deps.resumePausedSession(sessionId).resumed;
      return res.json({
        success: true,
        sessionId,
        queued: true,
        resumed: resumed || result._meta?.resumedInactiveSession === true,
        receipt,
      });
    } catch (error) {
      // The mailbox already accepted this input. A generic failure invites
      // a duplicate send, especially when a disconnected approval blocks launch.
      if (error instanceof FollowUpNotDeliveredError && error.sessionId === sessionId) {
        return res.status(409).json({
          code: error.code,
          saved: true,
          delivered: false,
          error: error.message,
          message: error.message,
        });
      }
      console.error(
        '[ChatsRouter] Failed to queue pending user message:',
        error
      );
      return res.status(500).json({ error: 'Failed to queue message' });
    }
  };
}
