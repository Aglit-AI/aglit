import {
  getApiUrl,
  getPublicChatApiKey,
  getRemoteSessionId,
  getRemoteSessionToken,
  getRemoteUserAuthHeaders,
} from '../config/api';
import { getSigningHeaders } from '../utils/requestSigning';
import {
  decryptPayloadForSession,
  encryptPayloadForSession,
  isEncryptedEnvelope,
  type EncryptedPayloadEnvelope,
  setServerEncryptionPublicKey,
} from '../utils/requestEncryption';

// Extend Window interface for stream handling
declare global {
  interface Window {
    handleStreamData?: (data: unknown) => void;
  }
}

// API request interface for the generic call method
interface APIRequest<TBody = unknown> {
  method: string;
  path: string;
  body?: TBody;
  params?: Record<string, string>;
  headers?: Record<string, string>;
  rawResponse?: boolean;
  isFormData?: boolean; // Flag to indicate FormData body
}

/**
 * Unified API service that automatically chooses between IPC (Electron) and REST (web)
 * based on the environment, without the calling code needing to know.
 *
 * Now uses a single generic call() method instead of individual wrapper methods.
 */
class UnifiedAPIService {
  private isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
  }

  private hasHeader(headers: Record<string, string>, name: string): boolean {
    const target = name.toLowerCase();
    return Object.keys(headers).some(headerName => headerName.toLowerCase() === target);
  }

  private shouldAttachPublicChatKey(resolvedPath: string): boolean {
    const normalized = resolvedPath.startsWith('/') ? resolvedPath : `/${resolvedPath}`;
    return (
      normalized.startsWith('/remote-access/public') ||
      normalized.startsWith('/sessions') ||
      normalized.startsWith('/agents/')
    );
  }

  private isElectron(): boolean {
    return !!(window.electronAPI && typeof window.electronAPI === 'object');
  }

  private getApiUrl(path: string): string {
    // Use the centralized getApiUrl which handles context detection via window globals
    // This properly handles: desktop (Electron), local dev (Vite), and remote contexts
    return getApiUrl(path);
  }

  /**
   * Generic method to call IPC endpoint (Electron) or REST endpoint (web)
   * Respects environment mode - no fallback behavior for security
   */
  async call<T = unknown, TBody = unknown>(request: APIRequest<TBody>): Promise<T> {
    // In remote/public chat, suppress agent list fetch spam (simple flag)
    if (
      typeof window !== 'undefined' &&
      (window as any).__CHAT_MODE__ === 'public' &&
      request.method?.toUpperCase() === 'GET' &&
      request.path?.startsWith('/agents')
    ) {
      const payload = { agents: [] as never[] };
      return payload as T;
    }

    // Use IPC in Electron environment (handle FormData conversion)
    if (this.isElectron() && !request.rawResponse) {
      const electronAPI = window.electronAPI as
        | { invoke?: (channel: string, payload: APIRequest<unknown>) => Promise<unknown> }
        | undefined;
      if (!electronAPI?.invoke) {
        throw new Error('Electron IPC not available');
      }

      try {
        let ipcRequest: APIRequest<unknown> = request as APIRequest<unknown>;

        // Convert FormData to base64 for IPC transmission
        if (request.isFormData && request.body instanceof FormData) {
          const formData = request.body;
          const entries: Record<
            string,
            | { type: 'file'; data: string; filename: string; mimetype: string }
            | { type: 'string'; data: string }
          > = {};

          // Extract files and convert to base64
          for (const [key, value] of formData.entries()) {
            if (value instanceof Blob) {
              const arrayBuffer = await value.arrayBuffer();
              const base64 = btoa(
                new Uint8Array(arrayBuffer).reduce(
                  (data, byte) => data + String.fromCharCode(byte),
                  ''
                )
              );
              entries[key] = {
                type: 'file',
                data: base64,
                filename: (value as File).name || 'recording.webm',
                mimetype: value.type || 'audio/webm',
              };
            } else {
              entries[key] = { type: 'string', data: String(value) };
            }
          }

          ipcRequest = {
            ...request,
            body: { _formData: entries } as unknown as TBody,
          };
        }

        const result = await electronAPI.invoke('api', ipcRequest);
        return result as T;
      } catch (ipcError) {
        const isOptionalFeature = this.isOptionalFeature(request.path);
        const is404Error = this.is404Error(ipcError);

        if (isOptionalFeature && is404Error) {
          console.warn(
            `⚠️ [API] Optional feature not available (IPC): ${request.method} ${request.path}`
          );
        } else {
          console.error(`❌ [API] ${request.method} ${request.path} IPC failed:`, ipcError);
        }
        throw ipcError;
      }
    }

    // Use REST in web environment or for FormData uploads
    try {
      // Substitute parameters in path for REST
      let resolvedPath = request.path;
      if (request.params) {
        for (const [key, value] of Object.entries(request.params)) {
          resolvedPath = resolvedPath.replace(`:${key}`, value);
        }
      }

      // Handle headers based on body type
      const headers: Record<string, string> = {
        ...(request.headers || {}),
      };

      const remoteAuthHeaders = getRemoteUserAuthHeaders();
      for (const [key, value] of Object.entries(remoteAuthHeaders)) {
        if (!(key in headers) && !(key.toLowerCase() in headers)) {
          headers[key] = value;
        }
      }

      if (typeof window !== 'undefined') {
        const remoteSessionToken = getRemoteSessionToken();
        if (remoteSessionToken && !this.hasHeader(headers, 'x-aglit-remote-session')) {
          headers['X-Aglit-Remote-Session'] = remoteSessionToken;
        }
      }

      const isPublicChatMode =
        typeof window !== 'undefined' && (window as any).__CHAT_MODE__ === 'public';
      const publicChatApiKey = getPublicChatApiKey();
      if (
        isPublicChatMode &&
        publicChatApiKey &&
        this.shouldAttachPublicChatKey(resolvedPath) &&
        !this.hasHeader(headers, 'x-api-key')
      ) {
        headers['x-api-key'] = publicChatApiKey;
      }
      let body: BodyInit | undefined;

      // Add request signing headers for ALL requests in remote session mode (2FA)
      // This protects both read (GET) and write (POST/PUT/DELETE) operations
      const remoteSessionId = getRemoteSessionId();

      // For requests in remote session mode, we need to ensure body consistency:
      // - Sign {} for empty bodies on mutating requests
      // - Send {} as actual body so server receives what was signed
      // This is critical because Express json() middleware parses {} from the wire,
      // and the server must verify JSON.stringify(req.body) + nonce matches the signature
      const isMutatingRequest =
        request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'OPTIONS';
      const shouldDefaultEmptyBody =
        isMutatingRequest &&
        remoteSessionId &&
        !request.isFormData &&
        (request.body === undefined || request.body === null);
      const canonicalBody: unknown = shouldDefaultEmptyBody ? {} : request.body;
      let payloadToSend: unknown = canonicalBody;

      if (remoteSessionId && !request.isFormData && payloadToSend !== undefined) {
        try {
          payloadToSend = await encryptPayloadForSession(remoteSessionId, payloadToSend);
        } catch (encryptionError) {
          console.warn('[API] Failed to encrypt request payload:', encryptionError);
          throw encryptionError;
        }
      }

      if (
        payloadToSend &&
        typeof payloadToSend === 'object' &&
        (payloadToSend as Partial<EncryptedPayloadEnvelope>)._aglitEncrypted === true
      ) {
        headers['X-Aglit-Encrypted'] = '1';
      }

      if (request.isFormData) {
        // For FormData, don't set Content-Type (browser will set it with boundary)
        body = request.body as BodyInit;
      } else if (payloadToSend !== undefined) {
        // For JSON, set Content-Type and stringify
        if (!('Content-Type' in headers) && !('content-type' in headers)) {
          headers['Content-Type'] = 'application/json';
        }
        body = JSON.stringify(payloadToSend);
      } else {
        // No body (non-mutating or non-remote session)
        body = undefined;
      }

      if (remoteSessionId && !request.isFormData) {
        try {
          // Sign the body object (not stringified) - server does the same
          // For GET requests, sign {} to match Express json() behavior
          const signingTarget =
            payloadToSend !== undefined
              ? payloadToSend
              : canonicalBody !== undefined
                ? canonicalBody
                : {};
          const signingHeaders = await getSigningHeaders(remoteSessionId, signingTarget ?? {});
          if (signingHeaders) {
            headers['x-aglit-request-nonce'] = signingHeaders['x-aglit-request-nonce'];
            headers['x-aglit-request-signature'] = signingHeaders['x-aglit-request-signature'];
          } else {
            console.warn(
              `[API] No signing key found for session ${remoteSessionId.slice(0, 8)}... (${request.method} ${resolvedPath})`
            );
          }
        } catch (signingError) {
          // Non-fatal: request proceeds without signing (server may reject if it requires signing)
          console.warn('[API] Failed to sign request:', signingError);
        }
      }

      const fetchOptions: RequestInit = {
        method: request.method,
        headers,
        body,
      };

      if (typeof window !== 'undefined') {
        fetchOptions.credentials = 'include';
      }

      const response = await fetch(this.getApiUrl(resolvedPath), fetchOptions);
      if (remoteSessionId) {
        const serverEncryptionKey = response.headers.get('x-aglit-server-encryption-key');
        if (serverEncryptionKey) {
          void setServerEncryptionPublicKey(remoteSessionId, serverEncryptionKey).catch(error => {
            console.warn(
              `[API] Failed to persist server encryption key for session ${remoteSessionId}:`,
              error
            );
          });
        }
      }

      if (request.rawResponse) {
        return response as unknown as T;
      }

      const contentType = response.headers.get('content-type') || '';
      const isJsonResponse = contentType.includes('application/json');
      const isEncryptedResponse = response.headers.get('x-aglit-encrypted') === '1';
      const responseText = await response.text();
      let parsedBody: unknown = null;

      if (isJsonResponse) {
        if (responseText.trim().length > 0) {
          let jsonPayload: unknown;
          try {
            jsonPayload = JSON.parse(responseText);
          } catch (parseError) {
            console.error('[API] Failed to parse JSON response:', parseError, responseText);
            throw new Error('Invalid JSON response received from server');
          }

          if (isEncryptedResponse) {
            if (!remoteSessionId) {
              throw new Error('Encrypted response received without an active remote session');
            }
            if (!isEncryptedEnvelope(jsonPayload)) {
              throw new Error('Encrypted response payload was malformed');
            }
            parsedBody = await decryptPayloadForSession(
              remoteSessionId,
              jsonPayload as EncryptedPayloadEnvelope
            );
          } else {
            parsedBody = jsonPayload;
          }
        } else {
          parsedBody = null;
        }
      } else {
        parsedBody = responseText;
      }

      if (!response.ok) {
        const errorBody = parsedBody;
        let errorMessage: string;

        if (this.isRecord(errorBody)) {
          const errorSection = this.isRecord(errorBody.error) ? errorBody.error : undefined;
          errorMessage =
            (errorSection?.message as string | undefined) ||
            (errorBody.error as string | undefined) ||
            (errorBody.message as string | undefined) ||
            `REST API error: ${response.status} ${response.statusText}`;
        } else if (typeof errorBody === 'string' && errorBody.trim().length > 0) {
          const trimmed = errorBody.trim();
          const normalized = trimmed.toLowerCase();
          const isHtmlError =
            normalized.startsWith('<!doctype') ||
            normalized.startsWith('<html') ||
            trimmed.includes('502 Bad Gateway') ||
            trimmed.includes('504 Gateway Timeout') ||
            trimmed.includes('Connecting to desktop agent');
          errorMessage = isHtmlError ? `Tunnel Error (HTTP ${response.status})` : trimmed;
        } else {
          errorMessage = `REST API error: ${response.status} ${response.statusText}`;
        }

        const error = new Error(errorMessage);
        const hint =
          this.isRecord(errorBody) &&
          this.isRecord(errorBody.error) &&
          this.isRecord(errorBody.error.data) &&
          typeof errorBody.error.data.hint === 'string'
            ? errorBody.error.data.hint
            : undefined;
        if (typeof hint === 'string' && hint.trim().length > 0) {
          (error as any).hint = hint.trim();
        }
        throw error;
      }

      return parsedBody as T;
    } catch (restError) {
      // Suppress console errors for known optional features with 404 errors
      const isOptionalFeature = this.isOptionalFeature(request.path);
      const is404Error = this.is404Error(restError);

      if (!isOptionalFeature || !is404Error) {
        console.error(`❌ [API] ${request.method} ${request.path} REST failed:`, restError);
      }

      throw restError;
    }
  }

  private isOptionalFeature(path: string): boolean {
    const optionalFeaturePaths = [
      '/terminals/profiles',
      '/terminals',
      '/mcp/experimental',
      '/system/read-tool-file',
      '/agents/root-agent/tools/execute',
    ];
    return optionalFeaturePaths.some(optionalPath => path.includes(optionalPath));
  }

  private is404Error(error: unknown): boolean {
    if (!error) return false;
    const message = error instanceof Error ? error.message : String(error);
    return message.includes('404') || message.toLowerCase().includes('not found');
  }

  resolveUrl(path: string): string {
    if (/^https?:\/\//i.test(path)) {
      return path;
    }
    return this.getApiUrl(path);
  }

  /**
   * Get environment information (isElectron, hasIPC, etc.)
   */
  getEnvironmentInfo(): { isElectron: boolean; hasIPC: boolean } {
    const isElectron = this.isElectron();
    return {
      isElectron,
      hasIPC: isElectron && !!(window.electronAPI && typeof window.electronAPI === 'object'),
    };
  }

  // Special streaming method that needs custom SSE handling
  async streamChat<TResponse = unknown>(
    chatId: string,
    requestBody: unknown,
    agentId: string
  ): Promise<TResponse> {
    // Try IPC first if available
    if (this.isElectron()) {
      try {
        const electronAPI = window.electronAPI as
          | { invoke?: (channel: string, payload: APIRequest<unknown>) => Promise<unknown> }
          | undefined;
        if (electronAPI?.invoke) {
          const result = await electronAPI.invoke('api', {
            method: 'POST',
            path: `/agents/${agentId}/send`,
            body: requestBody,
            params: { agentId },
          });
          return result as TResponse;
        }
      } catch {
        // Fall back to REST
      }
    }

    // Fallback to REST with proper SSE handling
    try {
      const response = await fetch(this.getApiUrl(`/agents/${agentId}/send`), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(requestBody),
      });

      if (!response.ok) {
        throw new Error(`REST API error: ${response.status} ${response.statusText}`);
      }

      // Handle SSE stream
      if (!response.body) {
        throw new Error('No response body for streaming');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let sawDone = false;

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          const chunk = decoder.decode(value);
          const lines = chunk.split('\n').filter(line => line.trim());

          for (const line of lines) {
            if (line.startsWith('data: ')) {
              try {
                const data = JSON.parse(line.slice(6)); // Remove 'data: ' prefix
                if (data && data.done) sawDone = true;
                if (window.handleStreamData) {
                  window.handleStreamData(data);
                }
              } catch {
                // Skip unparseable SSE data
              }
            }
          }
        }
      } finally {
        reader.releaseLock();
      }

      // If the server ended the stream without an explicit done event, emit one so UI can finalize
      if (!sawDone) {
        try {
          if (window.handleStreamData) {
            window.handleStreamData({ chatId, done: true });
          }
        } catch {}
      }

      return { success: true } as TResponse;
    } catch (restError) {
      console.error(`❌ [API] streamChat failed via both IPC and REST:`, restError);
      throw restError;
    }
  }

  async openExternal(url: string): Promise<void> {
    if (this.isElectron()) {
      const electronAPI = window.electronAPI as any;
      if (electronAPI?.openExternal) {
        await electronAPI.openExternal(url);
        return;
      }
    }

    await this.call<{ success: boolean }>({
      method: 'POST',
      path: '/system/open-external',
      body: { url },
    });
  }

  // Convenience methods for backward compatibility with tests
  async createChat(
    title?: string,
    initialMessage?: string,
    agentId?: string
  ): Promise<{ chat: any }> {
    return await this.call<{ chat: any }>({
      method: 'POST',
      path: '/chats',
      body: { title, initialMessage, agentId },
    });
  }

  async addMessage(chatId: string, message: any): Promise<{ success: boolean }> {
    return await this.call<{ success: boolean }>({
      method: 'POST',
      path: `/chats/${chatId}/messages`,
      body: { message },
    });
  }

  async executeTool(toolId: string, args: any): Promise<any> {
    return await this.call<any>({
      method: 'POST',
      path: '/tools/execute',
      body: { toolId, args },
    });
  }

  async showNotification(
    title: string,
    body: string,
    silent: boolean = false
  ): Promise<{ success: boolean }> {
    return await this.call<{ success: boolean }>({
      method: 'POST',
      path: '/system/notification',
      body: { title, body, silent },
    });
  }

  async executeAgentTool(
    agentId: string,
    payload:
      | { params: { name: string; arguments: any }; userId?: string; reason?: string }
      | { toolName: string; arguments: any; userId?: string; reason?: string }
  ): Promise<any> {
    const reason = payload.reason;
    const body =
      'params' in payload
        ? {
            ...payload,
            params: {
              ...payload.params,
              arguments: {
                ...payload.params.arguments,
                ...(reason ? { x_aglit_ai_tool_reason: reason } : {}),
              },
            },
          }
        : {
            params: {
              name: payload.toolName,
              arguments: {
                ...payload.arguments,
                ...(reason ? { x_aglit_ai_tool_reason: reason } : {}),
              },
            },
            ...(payload.userId ? { userId: payload.userId } : {}),
          };

    return await this.call({
      method: 'POST',
      path: `/agents/${agentId}/tools/execute`,
      body,
    });
  }
}

// Export singleton instance
const api = new UnifiedAPIService();
export default api;
