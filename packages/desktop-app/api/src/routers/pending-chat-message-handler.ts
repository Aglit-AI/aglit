import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import type { ToolExecutionContext } from '../services/tool/tool-provider-types';
import type { CallToolResult } from '@aglit-ai/types';

/** The composer uses the same audited chat acceptance path as agent messages. */
export function createPendingChatMessageHandler(deps: {
  decrypt: (req: Request, res: Response) => boolean;
  resolveAgentId: (
    sessionId: string,
    explicitAgentId?: string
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
    const explicitAgentId = [
      req.body?.agentId,
      req.query?.agentId,
      remoteReq.agentId,
    ].find((value) => typeof value === 'string' && value.trim()) as
      | string
      | undefined;
    const agentId = deps.resolveAgentId(sessionId, explicitAgentId?.trim());
    if (!agentId)
      return res.status(400).json({ error: 'Unknown chat session' });
    // Identity comes only from the authenticated middleware, never the request body.
    const userEmail =
      remoteReq.remoteUser?.email ??
      (req as Request & { userEmail?: string }).userEmail;
    try {
      const result = await deps.executeTool(
        'p1_chat',
        {
          action: 'queue_message',
          agent_id: agentId,
          session_id: sessionId,
          message,
          resume_inactive_session: true,
          focus: false,
        },
        {
          id: randomUUID(),
          agentId,
          sessionId,
          metadata: {
            userInitiated: true,
            ...(userEmail ? { remoteAuth: { userEmail } } : {}),
          },
        }
      );
      if (result.isError) {
        return res
          .status(400)
          .json({ error: 'Chat did not accept the pending message' });
      }
      const resumed = result._meta?.aideController === true ? false : deps.resumePausedSession(sessionId).resumed;
      return res.json({
        success: true,
        sessionId,
        queued: true,
        resumed: resumed || result._meta?.resumedInactiveSession === true,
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
