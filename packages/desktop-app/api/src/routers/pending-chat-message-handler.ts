import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import type { ToolExecutionContext } from '../services/tool/tool-provider-types';
import type { CallToolResult } from '@aglit-ai/types';
import type { ChatMessageAcceptanceReceipt } from '@aglit-ai/types/generated/runtime-api-types';
import { customerGuestConsoleReceipt } from '../middleware/customer-guest-console-authorization';
import { isAuthenticatedLocalSdkRequest } from '../services/sdk/local-sdk-authorization';

/** The composer uses the canonical chat controller, without granting its AI tool. */
export function createPendingChatMessageHandler(deps: {
  decrypt: (req: Request, res: Response) => boolean;
  resolveEmployeeId: (
    sessionId: string,
    explicitEmployeeId?: string
  ) => string | null;
  executeTool: (
    toolId: string,
    args: Record<string, unknown>,
    context: ToolExecutionContext
  ) => Promise<CallToolResult>;
  resumePausedSession: (sessionId: string) => { resumed: boolean };
}) {
  return async (req: Request, res: Response) => {
    if (!deps.decrypt(req, res)) return;
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        Object.keys(body).some(key => !['message','employeeId','clientMessageId','completionMode'].includes(key)) ||
        body.employeeId !== undefined && (typeof body.employeeId !== 'string' || !body.employeeId.trim()) ||
        body.clientMessageId !== undefined && (typeof body.clientMessageId !== 'string' ||
          !body.clientMessageId.trim() || body.clientMessageId.length > 256 || /[\r\n]/.test(body.clientMessageId)) ||
        body.completionMode !== undefined && !['queued','finalized'].includes(body.completionMode)) {
      return res.status(400).json({ error: 'Closed chat message input required' });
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
    const employeeId = deps.resolveEmployeeId(sessionId, explicitEmployeeId?.trim());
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
      const completionMode = body.completionMode ?? 'queued';
      const action = body.completionMode === undefined ? 'queue_message' : 'send_message';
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
            ...(localScope && isAuthenticatedLocalSdkRequest(req) ? { localSdkOperator: true } : {}),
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
        throw new Error('Original chat controller receipt differs');
      const receipt: ChatMessageAcceptanceReceipt = { requestId, employeeId, sessionId, action, completionMode };
      for (const key of ['provider','finalMessage','finalMessageSource','taskId','runId','status'] as const) {
        const value = meta[key];
        if (value === undefined) continue;
        const maximum = key === 'finalMessage' ? 65536 : 100;
        if (typeof value !== 'string' || value.length > maximum ||
            ['taskId','runId'].includes(key) && !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value) ||
            key === 'status' && !['pending','admitted','accepted'].includes(value))
          throw new Error('Bounded actual chat controller receipt required');
        Object.assign(receipt, { [key]: value });
      }
      for (const key of ['awaitFinalMessage','awaitFinalMessageTimedOut',
        'awaitFinalMessageBlockedByUnresolvedTodos','aideController'] as const) {
        if (meta[key] === undefined) continue;
        if (typeof meta[key] !== 'boolean') throw new Error('Actual chat controller receipt required');
        Object.assign(receipt, { [key]: meta[key] });
      }
      const resumed = result._meta?.aideController === true ? false : deps.resumePausedSession(sessionId).resumed;
      return res.json({
        success: true,
        sessionId,
        queued: true,
        resumed: resumed || result._meta?.resumedInactiveSession === true,
        receipt,
      });
    } catch (error) {
      console.error(
        '[ChatsRouter] Failed to queue pending user message:',
        error
      );
      return res.status(500).json({ error: 'Failed to queue message' });
    }
  };
}
