import { RuntimeApiEndpoint, type SessionConversation, type ToolInput } from '@aglit-ai/types';
import {
  decryptRemoteSessionPayload,
  deriveRemoteSessionAesKeyFromEcdh,
  isRemoteSessionEncryptedPayload,
  prepareEncryptedRemoteSessionRequest,
  prepareSignedRemoteSessionRequest,
  type RemoteSessionCryptoProvider,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import { createMobileRemoteRuntimeRequester } from '../lib/mobileRemoteRuntimeRequest';
import { buildMobileMcpToolCall } from '../lib/mobileMcpToolCall';
import type { MobileVoiceScope } from './mobileRealtimeVoiceController';
import type { MobileVoiceTurn } from './mobileVoiceOutbox';

type Endpoint = typeof RuntimeApiEndpoint.GET_CHAT | typeof RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC;
type Credentials = { accountId: string; provider: RemoteSessionCryptoProvider };
type Dependencies = {
  getAccountId(): string | null;
  /** Native shell refs only. Reject unknown devices; never accept keys or account identity from the WebView. */
  resolveCredentials(scope: MobileVoiceScope): Credentials;
  url(
    scope: MobileVoiceScope,
    endpoint: Endpoint,
    params: Record<string, string>,
    query: Record<string, string | number | boolean>
  ): string;
  refreshAccessTokenSafely(): Promise<void>;
  repairRemoteSessionAuth?(scope: MobileVoiceScope, reason?: string): Promise<boolean>;
};

const failure = (message: string, status: number) => Object.assign(new Error(message), { status });

export function createMobileVoiceRuntimeTransport(dependencies: Dependencies) {
  const requester = (scope: MobileVoiceScope, accountId: string) => {
    let responseProvider: RemoteSessionCryptoProvider | null = null;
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
        responseProvider = provider;
        return options?.encrypt
          ? prepareEncryptedRemoteSessionRequest(body, provider)
          : prepareSignedRemoteSessionRequest(body, provider);
      },
      parseRemoteJsonResponse: async <T>(response: Response): Promise<T> => {
        assertAccount();
        const payload: unknown = await response.json();
        if (!isRemoteSessionEncryptedPayload(payload)) {
          if (!response.ok) return { success: false, reason: 'remote_session_required' } as T;
          throw failure('Encrypted Voice response required.', 401);
        }
        if (!responseProvider?.encryption)
          throw failure('Voice response encryption is unavailable.', 401);
        // Use the keys captured for the actual request, never another selected device's AES cache.
        try {
          const aesKey = deriveRemoteSessionAesKeyFromEcdh(responseProvider.encryption);
          return decryptRemoteSessionPayload(aesKey, payload) as T;
        } catch (error) {
          // Native crypto errors have no remote-auth code. Preserve the repair
          // contract so the requester can bootstrap and retry with native keys.
          throw Object.assign(failure('Unable to decrypt this Voice response.', 401), {
            code: 'e2e_decrypt_failed',
            cause: error,
          });
        }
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
    run: (signal: AbortSignal) => Promise<T>
  ): Promise<T> => {
    const abort = new AbortController();
    const cancel = () => abort.abort();
    signal.addEventListener('abort', cancel);
    if (signal.aborted) abort.abort();
    const timer = setTimeout(cancel, 20_000);
    try {
      return await run(abort.signal);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    }
  };

  return {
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
          agentId: scope.agentId,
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
        data.conversation.agentId !== scope.agentId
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
        agent_id: scope.agentId,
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
          agentId: scope.agentId,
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
          agentId: scope.agentId,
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
