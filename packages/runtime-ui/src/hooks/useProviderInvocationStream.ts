import { deviceFetch } from '../api/device-channel';
import { runtimeAPI, type RuntimeEncryptedPayloadEnvelope } from '../api/runtime-api';
import { isPrivateNativeRuntimeView, mobileNativeRuntimeBridge } from '../api/private-native-runtime';
import { getPublicChatAuthSessionId } from '../config/api';
import {
  decryptBody as decryptSymmetricBody,
  encryptBody as encryptSymmetricBody,
  hasCryptoKey,
  isEncryptedPayload as isSymmetricEncryptedPayload,
} from '../utils/symmetricCrypto';

export class ProviderInvocationHttpError extends Error {
  constructor(public readonly status: number, statusText: string) {
    super(`REST API error: ${status} ${statusText}`);
    this.name = 'ProviderInvocationHttpError';
  }
}

const emptyStreamError =
  'The model request ended without returning a response. Check the provider connection and try again.';

interface ProviderInvocationStreamOptions {
  employeeId: string;
  deviceId?: string | null;
  body: {
    query: string;
    employeeId?: string;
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
    queuedMessageId?: string;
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
  const { employeeId, deviceId, body, onEvent, onStart, signal } = options;

  const notifyStart = (id: string) => {
    try {
      onStart?.(id);
    } catch (error) {
      console.warn('⚠️ [ProviderInvocationStream] onStart handler error:', error);
    }
  };

  const isElectron = typeof window !== 'undefined' && Boolean((window as any).electronAPI);
  const isDesktopContext = runtimeAPI.getContext() === 'desktop';
  const isNativeRuntime = Boolean(mobileNativeRuntimeBridge()) || isPrivateNativeRuntimeView();

  if (isElectron && isDesktopContext && !isNativeRuntime) {
    const electronAPI = (window as any).electronAPI;
    if (!electronAPI?.agentSessions?.executeOneShot) {
      throw new Error('Provider invocation IPC is not available');
    }

    const streamId = crypto.randomUUID();
    notifyStart(streamId);

    let receivedEvents = 0;
    const listener = (payload: any) => {
      try {
        const event = typeof payload === 'string' ? JSON.parse(payload) : payload;
        receivedEvents += 1;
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
      const result = await electronAPI.agentSessions.executeOneShot({
        ...body,
        employeeId,
        streamId,
      });
      if (receivedEvents === 0 && !signal?.aborted) {
        if (result?.success === false && Number.isInteger(result.status)) {
          throw new ProviderInvocationHttpError(result.status, result.error || 'Native chat request failed.');
        }
        onEvent({ type: 'error', error: emptyStreamError });
      }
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
    // Stream correlation belongs to the transport, not the closed public body.
    let requestBody: any = { ...body, employeeId };
    const isRemoteSessionContext = runtimeAPI.getContext() === 'remote';
    const isUserRemote = isRemoteSessionContext;
    const publicAuthSessionId = isRemoteSessionContext ? null : getPublicChatAuthSessionId();
    let remoteSessionAesKeyBase64: string | null = null;
    let response: Response;

    if (isNativeRuntime) {
      response = await runtimeAPI.fetchRaw('POST', '/chats/stream', requestBody, {
        sessionId: body.sessionId,
        headers: { Accept: 'text/event-stream' },
        signal: controller.signal,
      });
    } else if (isRemoteSessionContext) {
      const streamPath = deviceId?.trim()
        ? `/chats/stream?deviceId=${encodeURIComponent(deviceId.trim())}`
        : '/chats/stream';
      response = await runtimeAPI.fetchRaw('POST', streamPath, requestBody, {
        sessionId: body.sessionId,
        headers: { Accept: 'text/event-stream' },
        signal: controller.signal,
      });
      remoteSessionAesKeyBase64 = await runtimeAPI.tryGetSecurityDerivedAesKeyBase64();
    } else {
      if (publicAuthSessionId && (await hasCryptoKey(publicAuthSessionId))) {
        try {
          requestBody = await encryptSymmetricBody(publicAuthSessionId, requestBody);
          if (requestBody && typeof requestBody === 'object' && !Array.isArray(requestBody)) {
            requestBody.employeeId = employeeId;
          }
        } catch (encryptError) {
          console.warn(
            '⚠️ [ProviderInvocationStream] Failed to encrypt public request:',
            encryptError
          );
        }
      }

      const headers = await runtimeAPI.getRequestHeaders('POST', requestBody, {
        employeeId,
        sessionId: body.sessionId,
        path: '/chats/stream',
      });
      headers['Accept'] = 'text/event-stream';
      response = await deviceFetch(runtimeAPI.getProviderStreamUrl(employeeId), {
        method: 'POST',
        headers,
        body: JSON.stringify(requestBody),
        signal: controller.signal,
        credentials: typeof window !== 'undefined' ? 'include' : undefined,
      });
    }

    if (!response.ok || !response.body) {
      let detail = response.statusText;
      if (isNativeRuntime && !response.ok && response.headers.get('content-type') === 'application/json') {
        try {
          const rejection: unknown = await response.json();
          const error = rejection && typeof rejection === 'object' && 'error' in rejection ? rejection.error : undefined;
          if (typeof error === 'string' && error.trim() && error.length <= 2048) detail = error;
        } catch { /* Preserve the explicit status even if its error body is unavailable. */ }
      }
      throw new ProviderInvocationHttpError(response.status, detail);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let receivedEvents = 0;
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
          if (isEncryptedStream && isUserRemote && runtimeAPI.isSecurityEncryptedEnvelope(event)) {
            try {
              event = await runtimeAPI.decryptSecurityPayloadWithAesKeyBase64(
                event as RuntimeEncryptedPayloadEnvelope,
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
            !isRemoteSessionContext &&
            publicAuthSessionId &&
            isSymmetricEncryptedPayload(event)
          ) {
            event = await decryptSymmetricBody(publicAuthSessionId, event);
          }
          receivedEvents += 1;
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
          if (isEncryptedStream && isUserRemote && runtimeAPI.isSecurityEncryptedEnvelope(event)) {
            try {
              event = await runtimeAPI.decryptSecurityPayloadWithAesKeyBase64(
                event as RuntimeEncryptedPayloadEnvelope,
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
            !isRemoteSessionContext &&
            publicAuthSessionId &&
            isSymmetricEncryptedPayload(event)
          ) {
            event = await decryptSymmetricBody(publicAuthSessionId, event);
          }
          receivedEvents += 1;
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
    if (receivedEvents === 0 && !controller.signal.aborted) {
      // An admitted request may still exist on the device. Report the missing
      // response without throwing into the caller's automatic resend loop.
      onEvent({
        type: 'error',
        error: emptyStreamError,
      });
    }
  } finally {
    if (signal) {
      signal.removeEventListener('abort', abortHandler);
    }
  }
}
