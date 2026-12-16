import type { Request, Response } from 'express';
import { isSourceDevelopmentSdkOperator } from '../../source-development-sdk-operator';
import { customerGuestConsoleReceipt } from '../services/sdk/customer-guest-console-principal';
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
               !await remote.canAccessAttention?.({ sessionId, employeeId, recipientEmails: [] })) {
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
    const startedAt = Date.now();
    let stage = 'authorization';
    const log = (event: string, details: Record<string, unknown> = {}) => {
      // Closed diagnostics only: never log an offer, native error text or account state.
      const entry = { event, sessionId, callId, operation, stage,
        residentOwner: usesResidentCodexOwner(), elapsedMs: Date.now() - startedAt, ...details };
      if (process.env.AGLIT_DEV_COMPUTER_USE_ROOT) {
        process.stderr.write(`[CodexVoiceRequest] ${JSON.stringify(entry)}\n`);
      } else if (event === 'failed' || event === 'rejected') {
        console.error('[CodexVoiceRequest]', entry);
      }
    };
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
            !await remote.canAccessAttention?.({ sessionId, employeeId, recipientEmails: [] }))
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
    catch {
      log('rejected', { category: 'authorization' });
      return res.status(403).json({ error: 'Original authenticated chat required' });
    }
    const cancelled = new AbortController();
    const disconnected = () => cancelled.abort();
    res.once('close', disconnected);
    try {
      stage = stop ? 'stop' : 'native_offer';
      log('started');
      if (stop) {
        await stopOwnedCodexVoice({ sessionId, employeeId, callId, assertAuthorized });
        log('stopped');
        return res.json({ success: true });
      }
      const answer = await answerOwnedCodexVoice({ sessionId, employeeId, input: {
        callId, sdp: req.body.sdp, voice: req.body.voice,
      }, assertAuthorized, signal: cancelled.signal,
        prepareOwner: async signal => {
          stage = 'owner_preparation';
          log('preparing_owner');
          const ready = await prepareVoiceOwner(req, storage, sessionId, employeeId, assertAuthorized)(signal);
          log('owner_prepared', { ready });
          stage = 'native_offer';
          return ready;
        },
      });
      log('connected');
      return res.json(answer);
    } catch (error) {
      // Native errors may echo SDP or account state. Publish only closed categories.
      const message = error instanceof Error ? error.message : '';
      const code = (error as {code?: unknown})?.code;
      const nativeStatus = /\b(?:HTTP|status|code)\s*[:=]?\s*([45]\d\d)\b/i.exec(message)?.[1];
      const category = nativeStatus === '429' ? 'rate_limited'
        : code === -32601 ? 'unsupported'
        : code === -32600 || code === -32602 ? 'invalid_request'
        : /disabled|not enabled/i.test(message) ? 'feature_disabled'
        : /401|403|unauthori[sz]ed|forbidden/i.test(message) ? 'authorization'
        : /404|not found|does not exist/i.test(message) ? 'not_found'
        : /timed? out|too long/i.test(message) ? 'timeout'
        : /cancel|abort/i.test(message) ? 'cancelled'
        : /original native|chat.*ready/i.test(message) ? 'not_ready' : 'native_error';
      const reason = new Map([
        ['The original native conversation must be ready before starting Voice', 'native_owner_not_ready'],
        ['The native chat owner is not ready for Voice', 'native_owner_missing'],
        ['A native voice offer is already pending', 'offer_pending'],
        ['A native voice call is already active in this chat', 'call_active'],
        ['Native audio is already active in this chat', 'call_active'],
        ['Invalid voice offer', 'invalid_offer'],
        ['Voice start was cancelled', 'start_cancelled'],
        ['Model account pool unavailable', 'model_account_pool_unavailable'],
      ]).get(message) ?? category;
      const failureTags = ['realtime', 'websocket', 'handshake', 'sdp', 'audio', 'model', 'account',
        'quota', 'capacity', 'feature', 'protocol', 'transport', 'connection', 'credential', 'session',
        'unsupported', 'invalid', 'failed', 'closed', 'busy', 'limit', 'permission', 'response',
        'request', 'server', 'client'].filter(tag => new RegExp(`\\b${tag}\\b`, 'i').test(message));
      log('failed', { category, reason, failureTags,
        ...(nativeStatus ? { nativeStatus: Number(nativeStatus) } : {}), aborted: cancelled.signal.aborted,
        responseClosed: res.destroyed || res.writableEnded,
        ...(typeof code === 'number' && Number.isSafeInteger(code) ? { nativeCode: code } : {}) });
      if (res.destroyed || res.writableEnded) return;
      const rateLimited = category === 'rate_limited';
      return res.status(rateLimited ? 429 : 409).json({
        error: rateLimited ? 'Codex Voice is temporarily rate limited. Try again shortly.'
          : reason === 'native_owner_not_ready' || reason === 'native_owner_missing'
            ? 'The chat is still connecting to Codex. Try Voice again in a moment.'
          : reason === 'offer_pending' ? 'Voice is already connecting in this chat.'
          : reason === 'call_active' ? 'This chat already has an active audio session.'
          : category === 'timeout' ? 'Codex took too long to connect. Try Voice again.'
          : 'Native Codex voice is unavailable for this chat', category,
        ...(process.env.AGLIT_DEV_COMPUTER_USE_ROOT ? { diagnostic: { stage, reason, residentOwner: usesResidentCodexOwner() } } : {}),
        ...(typeof code === 'number' && Number.isSafeInteger(code) ? { nativeCode: code } : {}) });
    } finally { res.off('close', disconnected); }
  };
}
