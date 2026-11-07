import type { Request, Response } from 'express';
import { isSourceDevelopmentSdkOperator } from '../../source-development-sdk-operator';
import { customerGuestConsoleReceipt } from '../middleware/customer-guest-console-authorization';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { assertCanonicalChatScope } from '../middleware/canonical-chat-scope';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { isAuthenticatedLocalSdkRequest } from '../services/sdk/local-sdk-authorization';
import { wasSessionUserCancelled } from '../services/chat/chat-orchestrator-service';
import { answerOwnedCodexVoice, stopOwnedCodexVoice } from '../services/provider/codex-native-invocation';
import { validateModelOperation } from './model-connections-router';

let remainingDevVoiceRejections = 16;

/** Negotiation only; the existing admitted native chat retains account and turn ownership. */
export function createCodexNativeVoiceHandler(storage: FileStorageManager, stop: boolean) {
  return async (req: Request, res: Response) => {
    const operation = stop ? 'stopCodexVoiceCall' : 'answerCodexVoiceOffer';
    try {
      validateModelOperation(operation, req.body);
      if (!/^[A-Za-z0-9._-]{1,128}$/.test(req.params.sessionId) ||
          Object.keys(req.query).some(key => !['deviceId', 'workspaceId'].includes(key)))
        throw new Error('Invalid voice scope');
    } catch { return res.status(400).json({ error: 'Invalid native voice request' }); }
    const { employeeId, callId } = req.body;
    const sessionId = req.params.sessionId;
    const native = customerGuestConsoleReceipt(req);
    const remote = (req as RemoteAccessRequest).authorizedSessionEventScope;
    const sourceOperator = () => isAuthenticatedLocalSdkRequest(req) &&
      isSourceDevelopmentSdkOperator(req, storage.userDataPath);
    let authorizationStage = 'principal';
    const assertAuthorized = async () => {
      if (native) {
        authorizationStage = 'native_principal';
        await native.assertCurrent();
        authorizationStage = 'native_chat';
        if (!native.canReadSession(sessionId, employeeId)) throw new Error('Original chat authority required');
      } else if (remote) {
        authorizationStage = 'remote_chat';
        if ((req as RemoteAccessRequest).authorizedSessionEventScope !== remote ||
            !remote.canAccessAttention?.({ sessionId, employeeId, recipientEmails: [] }))
          throw new Error('Original chat authority required');
      } else {
        authorizationStage = 'local_sdk';
        if (!sourceOperator()) throw new Error('Original chat authority required');
        authorizationStage = 'local_device';
        const deviceId = getLocalSessionDeviceId();
        if (!deviceId) throw new Error('Original device authority required');
        authorizationStage = 'canonical_chat';
        assertCanonicalChatScope({ userDataPath: storage.userDataPath, sessionId,
          authorizedEmployeeId: employeeId, authorizedDeviceId: deviceId, requirePersistedScope: true });
      }
      authorizationStage = 'stopped_chat';
      if (!stop && wasSessionUserCancelled(sessionId)) throw new Error('Stopped native chat');
    };
    try { await assertAuthorized(); }
    catch {
      // Bounded source diagnostics contain closed stages only, never chat IDs, SDP or credentials.
      if (process.env.NODE_ENV === 'development' && remainingDevVoiceRejections-- > 0)
        console.error('[NativeVoiceAuthorization]', { stage: authorizationStage, operation });
      return res.status(403).json({ error: 'Original authenticated chat required' });
    }
    const cancelled = new AbortController();
    const disconnected = () => cancelled.abort();
    res.once('close', disconnected);
    try {
      if (stop) {
        await stopOwnedCodexVoice({ sessionId, employeeId, callId, assertAuthorized });
        return res.json({ success: true });
      }
      return res.json(await answerOwnedCodexVoice({ sessionId, employeeId, input: {
        callId, sdp: req.body.sdp, voice: req.body.voice,
      }, assertAuthorized, signal: cancelled.signal }));
    } catch (error) {
      if (res.destroyed || res.writableEnded) return;
      // Native errors may echo SDP or account state. Publish only closed categories.
      const message = error instanceof Error ? error.message : '';
      const code = (error as {code?: unknown})?.code;
      const category = code === -32601 ? 'unsupported'
        : code === -32600 || code === -32602 ? 'invalid_request'
        : /disabled|not enabled/i.test(message) ? 'feature_disabled'
        : /401|403|unauthori[sz]ed|forbidden/i.test(message) ? 'authorization'
        : /404|not found|does not exist/i.test(message) ? 'not_found'
        : /timed? out|too long/i.test(message) ? 'timeout'
        : /cancel|abort/i.test(message) ? 'cancelled'
        : /original native|chat.*ready/i.test(message) ? 'not_ready' : 'native_error';
      return res.status(409).json({ error: 'Native Codex voice is unavailable for this chat', category,
        ...(typeof code === 'number' && Number.isSafeInteger(code) ? { nativeCode: code } : {}) });
    } finally { res.off('close', disconnected); }
  };
}
