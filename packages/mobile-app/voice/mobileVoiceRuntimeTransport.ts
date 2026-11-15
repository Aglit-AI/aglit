import { reportMobileDevVoice } from './devVoiceDiagnostics';
import { mobileVoiceConnectionError } from './mobileVoiceConnectionError';
import { RuntimeApiEndpoint, type SessionConversation, type ToolInput, type OpenAiCodexRealtimeVoice } from '@aglit-ai/types';
import {
  readRemoteSessionJsonResponse,
  type RemoteSessionResponseDecoder,
  prepareEncryptedRemoteSessionRequest,
  prepareSignedRemoteSessionRequest,
  type RemoteSessionCryptoProvider,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import { createMobileRemoteRuntimeRequester } from '../lib/mobileRemoteRuntimeRequest';
import { buildMobileMcpToolCall } from '../lib/mobileMcpToolCall';
import type { MobileVoiceScope } from './mobileRealtimeVoiceController';
import type { MobileVoiceTurn } from './mobileVoiceOutbox';

export type MobileVoiceRuntimeEndpoint = typeof RuntimeApiEndpoint.GET_CHAT | typeof RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC | typeof RuntimeApiEndpoint.ANSWER_CODEX_VOICE_OFFER | typeof RuntimeApiEndpoint.STOP_CODEX_VOICE_CALL;
type Credentials = { accountId: string; provider: RemoteSessionCryptoProvider };
type Dependencies = {
  getAccountId(): string | null;
  /** Native shell refs only. Reject unknown devices; never accept keys or account identity from the WebView. */
  resolveCredentials(scope: MobileVoiceScope): Credentials;
  url(
    scope: MobileVoiceScope,
    endpoint: MobileVoiceRuntimeEndpoint,
    params: Record<string, string>,
    query: Record<string, string | number | boolean>
  ): string;
  refreshAccessTokenSafely(): Promise<void>;
  repairRemoteSessionAuth?(scope: MobileVoiceScope, reason?: string): Promise<boolean>;
};

const failure = (message: string, status: number) => Object.assign(new Error(message), { status });

export function createMobileVoiceRuntimeTransport(dependencies: Dependencies) {
  const requester = (scope: MobileVoiceScope, accountId: string) => {
    const assertAccount = () => {
      if (!accountId || dependencies.getAccountId() !== accountId) {
        throw failure('Voice account changed. Reopen this chat to reconnect.', 401);
      }
    };
    return createMobileRemoteRuntimeRequester({
      client: { url: dependencies.url },
      prepareRemoteSessionRequest: (body, options) => {
        assertAccount();
        const credentials = dependencies.resolveCredentials(scope);
        const provider = { ...credentials.provider, requestContext: options?.requestContext };
        if (
          credentials.accountId !== accountId ||
          !provider.signing?.privateKeyBase64 ||
          !provider.encryption?.privateKeyBase64 ||
          !provider.encryption.serverPublicKeyBase64 ||
          !provider.remoteSessionToken
        ) {
          throw failure('Native Voice requires this device’s existing authenticated keys.', 401);
        }
        return options?.encrypt
          ? prepareEncryptedRemoteSessionRequest(body, provider)
          : prepareSignedRemoteSessionRequest(body, provider);
      },
      parseRemoteJsonResponse: async <T>(response: Response, decoder?: RemoteSessionResponseDecoder): Promise<T> => {
        assertAccount();
        return readRemoteSessionJsonResponse<T>(response, decoder);
      },
      refreshAccessTokenSafely: async () => {
        assertAccount();
        await dependencies.refreshAccessTokenSafely();
        assertAccount();
      },
      repairRemoteSessionAuth: dependencies.repairRemoteSessionAuth
        ? async reason => {
            assertAccount();
            return dependencies.repairRemoteSessionAuth!(scope, reason);
          }
        : undefined,
    });
  };
  const bounded = async <T>(
    signal: AbortSignal,
    run: (signal: AbortSignal) => Promise<T>,
    timeoutMs = 20_000
  ): Promise<T> => {
    const abort = new AbortController();
    const cancel = () => abort.abort();
    signal.addEventListener('abort', cancel);
    if (signal.aborted) abort.abort();
    const timer = setTimeout(cancel, timeoutMs);
    try {
      return await run(abort.signal);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    }
  };

  return {
    createVoiceCall(scope: MobileVoiceScope, voice: OpenAiCodexRealtimeVoice, callId: string) {
      const target = { ...scope };
      const client = requester(target, dependencies.getAccountId() ?? '');
      const input = { employeeId: target.employeeId, callId };
      const query = { deviceId: target.deviceId };
      const abort = new AbortController();
      let offered = false;
      let stopped = false;
      let stopping: Promise<void> | undefined;
      const stop = (): Promise<void> => {
        if (stopped) return stopping ?? Promise.resolve();
        stopped = true;
        abort.abort();
        if (!offered) return Promise.resolve();
        const url = dependencies.url(target, RuntimeApiEndpoint.STOP_CODEX_VOICE_CALL,
          { sessionId: target.sessionId }, query);
        stopping = bounded(new AbortController().signal, async signal => {
          const { response } = await client.requestJson(url, {
            method: 'POST', body: input, encrypt: true, signal,
          });
          if (!response.ok) throw failure('Unable to stop this Voice call.', response.status);
        });
        return stopping;
      };
      return {
        stop,
        async answerOffer(sdp: string, signal: AbortSignal): Promise<{ sdp: string }> {
          if (offered || stopped || signal.aborted) throw new Error('Voice start was cancelled.');
          if (!sdp || sdp.length > 65536) throw new Error('Invalid voice offer.');
          offered = true;
          const cancel = () => { void stop().catch(() => {}); };
          signal.addEventListener('abort', cancel, { once: true });
          try {
            const url = dependencies.url(target, RuntimeApiEndpoint.ANSWER_CODEX_VOICE_OFFER,
              { sessionId: target.sessionId }, query);
            // The relay allows 75 seconds for offers that resume a cold owner.
            // Stop still uses the short cleanup budget above.
            const { response, data } = await bounded(abort.signal, signal =>
              client.requestJson<{ sdp?: string }>(url, {
                method: 'POST', body: { ...input, sdp, voice }, encrypt: true, signal,
              }), 75_000);
            reportMobileDevVoice('remote-offer-response', { status: response.status });
            if (!response.ok) {
              const detail = await client.parseResponse<unknown>(response).catch(() => null);
              throw failure(mobileVoiceConnectionError(response.status, detail), response.status);
            }
            if (stopped || signal.aborted) throw new Error('Voice start was cancelled.');
            if (typeof data?.sdp !== 'string' || !data.sdp || data.sdp.length > 65536)
              throw failure('Invalid Voice answer.', 502);
            return { sdp: data.sdp };
          } catch (error) {
            // Report the offer failure promptly. Cleanup remains idempotent
            // and uses this offer's call ID even if another call starts.
            void stop().catch(() => {});
            throw error;
          } finally {
            signal.removeEventListener('abort', cancel);
          }
        },
      };
    },
    readConversation: async (
      scope: MobileVoiceScope,
      signal: AbortSignal
    ): Promise<SessionConversation> => {
      const accountId = dependencies.getAccountId() ?? '';
      const url = dependencies.url(
        scope,
        RuntimeApiEndpoint.GET_CHAT,
        { sessionId: scope.sessionId },
        {
          employeeId: scope.employeeId,
          deviceId: scope.deviceId,
          includeMessages: true,
          includeToolExecutions: true,
          includeFullToolData: false,
          messageLimit: 100,
          toolExecutionLimit: 100,
        }
      );
      const { response, data } = await bounded(signal, boundedSignal =>
        requester(scope, accountId).requestJson<{
          success: boolean;
          conversation?: SessionConversation;
        }>(url, {
          signal: boundedSignal,
          extraHeaders: { Accept: 'application/json' },
        })
      );
      if (!response.ok) throw failure('Unable to read this Voice chat.', response.status);
      if (
        !data?.success ||
        data.conversation?.id !== scope.sessionId ||
        data.conversation.employeeId !== scope.employeeId
      )
        throw failure('Voice chat ownership changed.', 403);
      return data.conversation;
    },
    deliver: async (turn: MobileVoiceTurn, signal: AbortSignal): Promise<void> => {
      const scope = turn.scope;
      // The existing composer path persists an idempotent mailbox and user card before waking a provider.
      // /chats/stream JSON mode currently returns before persistence and cannot be a durable receipt.
      const args: ToolInput<'p1_chat'> & Record<string, unknown> = {
        action: 'queue_message',
        employee_id: scope.employeeId,
        session_id: scope.sessionId,
        message: turn.text,
        client_message_id: turn.clientMessageId,
        resume_inactive_session: true,
        __userInitiated: true,
      };
      const request = {
        ...buildMobileMcpToolCall({
          toolName: 'p1_chat',
          args,
          reason: 'Send completed Voice speech to this chat.',
          idPrefix: 'native-voice',
        }),
        id: 'queue:' + scope.sessionId + ':' + turn.clientMessageId,
        context: {
          sessionId: scope.sessionId,
          employeeId: scope.employeeId,
          userHidden: true,
        },
        _meta: {
          sessionId: scope.sessionId,
          conversationSessionId: scope.sessionId,
          stream: false,
          source: 'user',
        },
      };
      const url = dependencies.url(
        scope,
        RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC,
        {},
        {
          employeeId: scope.employeeId,
          deviceId: scope.deviceId,
        }
      );
      const { response, data } = await bounded(signal, boundedSignal =>
        requester(scope, turn.accountId).requestJson<{
          error?: unknown;
          result?: {
            isError?: boolean;
            _meta?: { action?: string; sessionId?: string };
          };
        }>(url, {
          method: 'POST',
          body: request,
          encrypt: true,
          signal: boundedSignal,
          extraHeaders: { Accept: 'application/json' },
        })
      );
      if (!response.ok) throw failure('Unable to confirm Voice delivery.', response.status);
      if (data?.error || data?.result?.isError)
        throw failure('This chat rejected Voice delivery.', 403);
      if (
        data?.result?._meta?.action !== 'queue_message' ||
        data.result._meta.sessionId !== scope.sessionId
      ) {
        throw failure('Voice delivery acknowledgement was incomplete.', 502);
      }
    },
  };
}
