import { Request, Response } from 'express';

import {
  addSubscriber,
  getActiveProviderInvocations,
  removeSubscriber,
} from '../../chat/chat-orchestrator-service';
import type { ActiveSessionSnapshot } from '../../chat/chat-orchestrator-service';

interface ReconnectHandlerParams {
  req: Request;
  res: Response;
  sessionId: string;
  employeeId: string;
  allowFallback?: boolean;
  includeHidden?: boolean;
}

/**
 * Handles the reconnection flow for an existing invocation stream.
 * Returns true when the request was handled (headers sent / response managed).
 */
export const handleReconnection = async ({
  req,
  res,
  sessionId,
  employeeId,
  allowFallback = false,
  includeHidden = false,
}: ReconnectHandlerParams): Promise<boolean> => {
  console.log(`🔄 [ProviderInvocationRouter] Reconnecting to session: ${sessionId}`);

  const registeredInvocations = getActiveProviderInvocations(includeHidden);
  const existingSession = registeredInvocations.find(
    (inv: ActiveSessionSnapshot) => inv.sessionId === sessionId || inv.streamId === sessionId
  );

  if (!existingSession) {
    console.log(
      `⚠️ [ProviderInvocationRouter] No active session found for reconnection: ${sessionId}`
    );
    if (allowFallback) {
      return false;
    }
    res.write(
      `data: ${JSON.stringify({
        type: 'session_stop',
        message: 'Session not active',
        reason: 'not_active',
        status: 'ended',
        success: false,
        sessionId,
        employeeId,
      })}\n\n`
    );
    res.end();
    return true;
  }

  if (existingSession.status === 'stopped' || existingSession.status === 'ended') {
    console.log(
      `⚠️ [ProviderInvocationRouter] Session is ${existingSession.status}, cannot reconnect: ${sessionId}`
    );
    if (allowFallback) {
      return false;
    }
    res.write(
      `data: ${JSON.stringify({
        type: 'session_stop',
        message: `Session ${existingSession.status}`,
        reason: existingSession.status,
        status: existingSession.status,
        success: existingSession.status === 'ended',
        sessionId,
        employeeId,
      })}\n\n`
    );
    res.end();
    return true;
  }

  console.log(
    `✅ [ProviderInvocationRouter] Found active session for reconnection: ${existingSession.streamId}`
  );

  if (!res.headersSent) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }
  }

  const writeEvent = (event: Record<string, unknown>) => {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    }
  };

  // Check if request/response is already closed before adding subscriber
  // This can happen if the connection was already terminated
  if (req.destroyed || res.writableEnded) {
    console.log(
      `⚠️ [ProviderInvocationRouter] Request already closed, cannot reconnect: ${sessionId}`
    );
    return true;
  }

  const subscribed = addSubscriber(existingSession.streamId, writeEvent);
  if (!subscribed) {
    console.log(
      `⚠️ [ProviderInvocationRouter] Failed to add subscriber for: ${existingSession.streamId}`
    );
    res.write(
      `data: ${JSON.stringify({ type: 'error', error: 'Failed to subscribe to stream' })}\n\n`
    );
    res.end();
    return true;
  }

  console.log(
    `✅ [ProviderInvocationRouter] Added subscriber for reconnection: ${existingSession.streamId} (agent: ${employeeId})`
  );

  let clientDisconnected = false;
  const handleDisconnect = (source: string) => {
    if (clientDisconnected) return;
    clientDisconnected = true;
    console.log(
      `🔌 [ProviderInvocationRouter] Reconnected client disconnected: ${sessionId} (source: ${source})`
    );
    removeSubscriber(existingSession.streamId, writeEvent);
  };

  req.on('close', () => handleDisconnect('req.close'));
  req.on('aborted', () => handleDisconnect('req.aborted'));
  res.on('close', () => handleDisconnect('res.close'));
  res.on('finish', () => handleDisconnect('res.finish'));

  writeEvent({ type: 'reconnected', sessionId });

  console.log(
    `✅ [ProviderInvocationRouter] Reconnection established, waiting for events: ${sessionId}`
  );

  return true;
};
