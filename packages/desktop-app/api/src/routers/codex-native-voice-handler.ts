import type { Request, Response } from 'express';
import { isSourceDevelopmentSdkOperator } from '../../source-development-sdk-operator';
import { customerGuestConsoleReceipt } from '../middleware/customer-guest-console-authorization';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { assertCanonicalChatScope } from '@aglit-ai/runtime-api/node/conversations/canonical-chat-scope';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { isAuthenticatedLocalSdkRequest } from '../services/sdk/local-sdk-authorization';
import { invokeSession, wasSessionUserCancelled } from '../services/chat/chat-orchestrator-service';
import { nativeHistoryRequestBinding } from '../middleware/native-history-routing';
import { answerOwnedCodexVoice, prepareNewNativeVoiceOwner, stopOwnedCodexVoice } from '../services/provider/codex-native-invocation';
import { validateModelOperation } from './model-connections-router';
import { usesResidentCodexOwner } from '../services/provider/codex-resident-policy';

function prepareVoiceOwner(
  req: Request, storage: FileStorageManager, sessionId: string, employeeId: string,
  assertAuthorized: () => Promise<void>
) {
  return async (signal: AbortSignal) => {
    const history = nativeHistoryRequestBinding(req, sessionId);
    if (history) {
      if (history.scope.employeeId !== employeeId) return false;
      await history.scope.assertCurrent();
    } else {
      const deviceId = getLocalSessionDeviceId();
      if (!deviceId) throw new Error('Original device authority required');
      assertCanonicalChatScope({ userDataPath: storage.userDataPath, sessionId,
        authorizedEmployeeId: employeeId, authorizedDeviceId: deviceId, requirePersistedScope: true });
    }
    await assertAuthorized();
    signal.throwIfAborted();
    return invokeSession({ employeeId, sessionId, query: '',
      voiceMode: true, recordUserMessage: false, suppressUserMessageLog: true,
      ...(history ? { codexResumeSessionId: history.binding.threadId } : {}),
      returnAfterStart: true, signal });
  };
}

/** The init hint applies only to the newly created, persisted chat under this grant. */
export function prepareInitializedNativeVoice(
  req: Request, storage: FileStorageManager, sessionId: string, employeeId: string
) {
  if (!usesResidentCodexOwner()) return;
  const native = customerGuestConsoleReceipt(req);
  const remote = (req as RemoteAccessRequest).authorizedSessionEventScope;
  if (!native && !remote) return;
  const assertAuthorized = async () => {
    if (native) {
      await native.assertCurrent();
      if (!native.canReadSession(sessionId, employeeId)) throw new Error('Original chat authority required');
    } else if (!remote || remote.deviceId !== getLocalSessionDeviceId() ||
               !remote.canAccessAttention?.({ sessionId, employeeId, recipientEmails: [] })) {
      throw new Error('Original chat authority required');
    }
    if (wasSessionUserCancelled(sessionId)) throw new Error('Stopped native chat');
  };
  prepareNewNativeVoiceOwner(sessionId, employeeId,
    prepareVoiceOwner(req, storage, sessionId, employeeId, assertAuthorized));
}

/** Negotiation only; the existing admitted native chat retains account and turn ownership. */
export function createCodexNativeVoiceHandler(storage: FileStorageManager, stop: boolean) {
  return async (req: Request, res: Response) => {
    const operation = stop ? 'stopCodexVoiceCall' : 'answerCodexVoiceOffer';
    try {
      validateModelOperation(operation, req.body);
      if (!/^[A-Za-z0-9._-]{1,128}$/.test(req.params.sessionId) ||
          Object.keys(req.query).some(key => !['deviceId'].includes(key)))
        throw new Error('Invalid voice scope');
    } catch { return res.status(400).json({ error: 'Invalid native voice request' }); }
    const { employeeId, callId } = req.body;
    const sessionId = req.params.sessionId;
    const native = customerGuestConsoleReceipt(req);
    const remote = (req as RemoteAccessRequest).authorizedSessionEventScope;
    const sourceOperator = () => isAuthenticatedLocalSdkRequest(req) &&
      isSourceDevelopmentSdkOperator(req, storage.userDataPath);
    const assertAuthorized = async () => {
      if (native) {
        await native.assertCurrent();
        if (!native.canReadSession(sessionId, employeeId)) throw new Error('Original chat authority required');
      } else if (remote) {
        if ((req as RemoteAccessRequest).authorizedSessionEventScope !== remote ||
            !remote.canAccessAttention?.({ sessionId, employeeId, recipientEmails: [] }))
          throw new Error('Original chat authority required');
      } else {
        if (!sourceOperator()) throw new Error('Original chat authority required');
        const deviceId = getLocalSessionDeviceId();
        if (!deviceId) throw new Error('Original device authority required');
        assertCanonicalChatScope({ userDataPath: storage.userDataPath, sessionId,
          authorizedEmployeeId: employeeId, authorizedDeviceId: deviceId, requirePersistedScope: true });
      }
      if (!stop && wasSessionUserCancelled(sessionId)) throw new Error('Stopped native chat');
    };
    try { await assertAuthorized(); }
    catch { return res.status(403).json({ error: 'Original authenticated chat required' }); }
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
      }, assertAuthorized, signal: cancelled.signal,
        prepareOwner: prepareVoiceOwner(req, storage, sessionId, employeeId, assertAuthorized),
      }));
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
