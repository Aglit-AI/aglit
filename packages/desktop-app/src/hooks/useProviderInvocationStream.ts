import { runtimeAPI } from '../api/runtime-api';
import {
  getPublicChatAuthSessionId, isRemoteUserChat, isRemoteAccessPagePath, } from '../config/api';
import { getRemoteRuntime } from '../config/remote-runtime';
import { decryptPayloadWithAesKeyBase64 } from '@aglit-ai/crypto';
import { encryptPayload, isEncryptedEnvelope, tryGetDerivedAesKeyBase64, type EncryptedPayloadEnvelope } from '@aglit-ai/crypto';
import {
  decryptBody as decryptSymmetricBody,
  encryptBody as encryptSymmetricBody,
  hasCryptoKey,
  isEncryptedPayload as isSymmetricEncryptedPayload,
} from '../utils/symmetricCrypto';

interface ProviderInvocationStreamOptions {
  agentId: string;
  body: {
    query: string;
    agentId?: string;
    attachments?: Array<{
      name: string;
      mimeType: string;
      size: number;
      base64: string;
    }>;
    sessionId?: string;
    suppressUserMessageLog?: boolean;
    enableBrowserStream?: boolean;
    enableDesktopStream?: boolean;
    enableBrowserStreaming?: boolean;
    enableDesktopStreaming?: boolean;
    voiceMode?: boolean;
    reconnect?: boolean;
  };
  onEvent: (event: any) => void;
  onStart?: (streamId: string) => void;
  signal?: AbortSignal;
}

function generateStreamId(prefix: string = 'stream'): string {
  const generate = () => {
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
      }
    } catch {
      /* ignore */
    }
    return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`;
  };

  return `${prefix}:${generate()}`;
}

export async function streamProviderInvocation(
  options: ProviderInvocationStreamOptions
): Promise<void> {
  const { agentId, body, onEvent, onStart, signal } = options;

  const notifyStart = (id: string) => {
    try {
      onStart?.(id);
    } catch (error) {
      console.warn('⚠️ [ProviderInvocationStream] onStart handler error:', error);
    }
  };

  const isElectron = typeof window !== 'undefined' && Boolean((window as any).electronAPI);
  const isDesktopContext = runtimeAPI.getContext() === 'desktop';

  if (isElectron && isDesktopContext) {
    const electronAPI = (window as any).electronAPI;
    if (!electronAPI?.agentSessions?.executeOneShot) {
      throw new Error('Provider invocation IPC is not available');
    }

    const streamId = crypto.randomUUID();
    notifyStart(streamId);

    let loggedCount = 0;
    const listener = (payload: any) => {
      try {
        const event = typeof payload === 'string' ? JSON.parse(payload) : payload;
        if (typeof window !== 'undefined' && (window as any).avatarOverlayAPI && loggedCount < 5) {
          loggedCount += 1;
          console.log('[ProviderInvocationStream] Overlay event', {
            type:
              event && typeof event === 'object' ? (event as { type?: string }).type : undefined,
          });
        }
        onEvent(event);
      } catch (error) {
        console.warn('⚠️ [ProviderInvocationStream] IPC event parse failed:', error);
      }
    };

    const unsubscribe = electronAPI.agentSessions.onExecuteOneShotStream(streamId, listener);

    const cancel = () => {
      try {
        electronAPI.agentSessions.cancelExecuteOneShot(streamId);
      } catch (error) {
        console.warn('⚠️ [ProviderInvocationStream] Cancel failed:', error);
      }
    };

    const abortHandler = () => cancel();
    if (signal) {
      if (signal.aborted) {
        abortHandler();
      } else {
        signal.addEventListener('abort', abortHandler, { once: true });
      }
    }

    try {
      await electronAPI.agentSessions.executeOneShot({
        ...body,
        agentId,
        streamId,
      });
    } finally {
      if (signal) {
        signal.removeEventListener('abort', abortHandler);
      }
      electronAPI.agentSessions.removeExecuteOneShotListeners(streamId);
      if (typeof unsubscribe === 'function') {
        unsubscribe();
      }
    }

    return;
  }

  // REST fallback using SSE
  // Use RuntimeAPI for consistent URL generation across all contexts
  const url = runtimeAPI.getProviderStreamUrl(agentId);
  const controller = new AbortController();

  const abortHandler = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener('abort', abortHandler, { once: true });
    }
  }

  const streamId = generateStreamId('http');
  notifyStart(streamId);

  try {
    // Use RuntimeAPI for consistent header construction including:
    // - OAuth authorization headers
    // - 2FA session token (X-Aglit-Remote-Session)
    // - Public chat API key
    // - Request signing for mutations
    let requestBody: any = { ...body, agentId, streamId };
    const hasRemoteAccessContext =
      Boolean(getRemoteRuntime().workspaceId) ||
      (typeof window !== 'undefined' && isRemoteAccessPagePath(window.location.pathname));
    const isRemoteSessionContext = isRemoteUserChat() || hasRemoteAccessContext;
    const isUserRemote = isRemoteSessionContext;
    const publicAuthSessionId = isRemoteSessionContext ? null : getPublicChatAuthSessionId();

    // Encrypt request body for remote sessions (required by server middleware)
    if (isRemoteSessionContext) {
      try {
        requestBody = await encryptPayload(requestBody);
        if (requestBody && typeof requestBody === 'object' && !Array.isArray(requestBody)) {
          requestBody.agentId = agentId;
        }
      } catch (encryptError) {
        console.warn('⚠️ [ProviderInvocationStream] Failed to encrypt request:', encryptError);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('remoteSessionAuthRequired', {
              detail: { source: 'provider-stream', reason: 'no_encryption_key' },
            })
          );
        }
        throw new Error('Encryption key missing - please re-authenticate');
      }
    } else if (publicAuthSessionId && (await hasCryptoKey(publicAuthSessionId))) {
      try {
        requestBody = await encryptSymmetricBody(publicAuthSessionId, requestBody);
        if (requestBody && typeof requestBody === 'object' && !Array.isArray(requestBody)) {
          requestBody.agentId = agentId;
        }
      } catch (encryptError) {
        console.warn(
          '⚠️ [ProviderInvocationStream] Failed to encrypt public request:',
          encryptError
        );
      }
    }

    const headers = await runtimeAPI.getRequestHeaders('POST', requestBody, {
      agentId,
      sessionId: body.sessionId,
      path: '/chats/stream',
    });
    headers['Accept'] = 'text/event-stream';
    const remoteSessionAesKeyBase64 = isRemoteSessionContext
      ? await tryGetDerivedAesKeyBase64()
      : null;

    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(requestBody),
      signal: controller.signal,
      credentials: typeof window !== 'undefined' ? 'include' : undefined,
    });

    if (!response.ok || !response.body) {
      throw new Error(`REST API error: ${response.status} ${response.statusText}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const isEncryptedStream = response.headers.get('x-aglit-encrypted') === '1';

    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const segments = buffer.split('\n\n');
      buffer = segments.pop() || '';

      for (const segment of segments) {
        const trimmedSegment = segment.trim();
        if (!trimmedSegment.startsWith('data: ')) {
          continue;
        }

        const payload = trimmedSegment.slice(6);
        if (!payload) {
          continue;
        }

        try {
          let event = JSON.parse(payload);
          if (isEncryptedStream && isUserRemote && isEncryptedEnvelope(event)) {
            try {
              event = await decryptPayloadWithAesKeyBase64(
                event as EncryptedPayloadEnvelope,
                remoteSessionAesKeyBase64
              );
            } catch (decryptError) {
              console.warn(
                '⚠️ [ProviderInvocationStream] Decryption failed, triggering re-auth:',
                decryptError
              );
              if (typeof window !== 'undefined') {
                window.dispatchEvent(
                  new CustomEvent('remoteSessionAuthRequired', {
                    detail: { source: 'provider-stream', reason: 'no_encryption_key' },
                  })
                );
              }
              throw decryptError;
            }
          } else if (
            isEncryptedStream &&
            !hasRemoteAccessContext &&
            publicAuthSessionId &&
            isSymmetricEncryptedPayload(event)
          ) {
            event = await decryptSymmetricBody(publicAuthSessionId, event);
          }
          onEvent(event);
        } catch (error) {
          console.warn('⚠️ [ProviderInvocationStream] SSE event parse failed:', error, segment);
        }
      }
    }

    // Process any trailing event that didn't end with a double newline
    const trailing = buffer.trim();
    if (trailing.startsWith('data: ')) {
      const payload = trailing.slice(6);
      if (payload) {
        try {
          let event = JSON.parse(payload);
          if (isEncryptedStream && isUserRemote && isEncryptedEnvelope(event)) {
            try {
              event = await decryptPayloadWithAesKeyBase64(
                event as EncryptedPayloadEnvelope,
                remoteSessionAesKeyBase64
              );
            } catch (decryptError) {
              console.warn(
                '⚠️ [ProviderInvocationStream] Decryption failed, triggering re-auth:',
                decryptError
              );
              if (typeof window !== 'undefined') {
                window.dispatchEvent(
                  new CustomEvent('remoteSessionAuthRequired', {
                    detail: { source: 'provider-stream', reason: 'no_encryption_key' },
                  })
                );
              }
              throw decryptError;
            }
          } else if (
            isEncryptedStream &&
            !hasRemoteAccessContext &&
            publicAuthSessionId &&
            isSymmetricEncryptedPayload(event)
          ) {
            event = await decryptSymmetricBody(publicAuthSessionId, event);
          }
          onEvent(event);
        } catch (error) {
          console.warn(
            '⚠️ [ProviderInvocationStream] SSE trailing event parse failed:',
            error,
            buffer
          );
        }
      }
    }
  } finally {
    if (signal) {
      signal.removeEventListener('abort', abortHandler);
    }
  }
}
