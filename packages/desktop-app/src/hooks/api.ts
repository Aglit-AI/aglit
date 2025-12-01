import {
  getApiUrl,
  getPublicChatApiKey,
  getRemoteSessionId,
  getRemoteSessionToken,
  getRemoteUserAuthHeaders,
} from '../config/api';
import { getSigningHeaders } from '../utils/requestSigning';

// Extend Window interface for stream handling
declare global {
  interface Window {
    handleStreamData?: (data: any) => void;
  }
}

// API request interface for the generic call method
interface APIRequest {
  method: string;
  path: string;
  body?: any;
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
  async call<T = any>(request: APIRequest): Promise<T> {
    // In remote/public chat, suppress agent list fetch spam (simple flag)
    if (
      typeof window !== 'undefined' &&
      (window as any).__CHAT_MODE__ === 'public' &&
      request.method?.toUpperCase() === 'GET' &&
      request.path?.startsWith('/agents')
    ) {
      const payload: any = { agents: [] };
      return payload as T;
    }

    // Use IPC in Electron environment (handle FormData conversion)
    if (this.isElectron() && !request.rawResponse) {
      const electronAPI = window.electronAPI as any;
      if (!electronAPI?.invoke) {
        throw new Error('Electron IPC not available');
      }

      try {
        let ipcRequest = request;

        // Convert FormData to base64 for IPC transmission
        if (request.isFormData && request.body instanceof FormData) {
          const formData = request.body;
          const entries: any = {};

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
            body: { _formData: entries },
          };
        }

        const result = await electronAPI.invoke('api', ipcRequest);
        return result;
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
      let body: any;

      // Add request signing headers for mutating requests in remote session mode
      const isMutatingRequest =
        request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'OPTIONS';
      const remoteSessionId = getRemoteSessionId();

      // For mutating requests in remote session mode, we need to ensure body consistency:
      // - Sign {} for empty bodies
      // - Send {} as actual body so server receives what was signed
      // This is critical because Express json() middleware parses {} from the wire,
      // and the server must verify JSON.stringify(req.body) + nonce matches the signature
      let bodyToSign: unknown = request.body;
      if (isMutatingRequest && remoteSessionId && !request.isFormData && !request.body) {
        // Use {} for empty body to ensure signature matches what server receives
        bodyToSign = {};
      }

      if (request.isFormData) {
        // For FormData, don't set Content-Type (browser will set it with boundary)
        body = request.body; // FormData object
      } else if (request.body || (isMutatingRequest && remoteSessionId)) {
        // For JSON, set Content-Type and stringify
        // Also send {} for signed requests with no body to match signature
        if (!('Content-Type' in headers) && !('content-type' in headers)) {
          headers['Content-Type'] = 'application/json';
        }
        body = JSON.stringify(bodyToSign);
      } else {
        // No body (non-mutating or non-remote session)
        body = undefined;
      }

      if (isMutatingRequest && remoteSessionId && !request.isFormData) {
        try {
          // Sign the body object (not stringified) - server does the same
          const signingHeaders = await getSigningHeaders(remoteSessionId, bodyToSign);
          if (signingHeaders) {
            headers['x-aglit-request-nonce'] = signingHeaders['x-aglit-request-nonce'];
            headers['x-aglit-request-signature'] = signingHeaders['x-aglit-request-signature'];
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

      if (!response.ok) {
        let errorBody: any = null;
        const contentType = response.headers.get('content-type');
        const canParseJson = contentType && contentType.includes('application/json');

        if (canParseJson) {
          try {
            errorBody = await response.json();
          } catch {
            // Ignore JSON parse errors; fall back to status text
          }
        } else {
          try {
            const textBody = await response.text();
            // Check if this is an HTML error page (tunnel/proxy error)
            const isHtmlError =
              textBody &&
              (textBody.trim().toLowerCase().startsWith('<!doctype') ||
                textBody.trim().startsWith('<html') ||
                textBody.includes('502 Bad Gateway') ||
                textBody.includes('504 Gateway Timeout') ||
                textBody.includes('Connecting to desktop agent'));

            // Only capture non-HTML responses as error context
            if (!isHtmlError && textBody) {
              errorBody = textBody;
            } else if (isHtmlError) {
              // For HTML errors, use a generic message instead of full HTML
              errorBody = `Tunnel Error (HTTP ${response.status})`;
            } else {
              errorBody = null;
            }
          } catch {
            // Ignore text read errors
          }
        }

        const errorMessage =
          (errorBody && typeof errorBody === 'object' && errorBody.error?.message) ||
          (typeof errorBody === 'string' && errorBody.trim().length > 0
            ? errorBody.trim()
            : null) ||
          `REST API error: ${response.status} ${response.statusText}`;

        const error = new Error(errorMessage);
        const hint =
          errorBody &&
          typeof errorBody === 'object' &&
          errorBody.error &&
          typeof errorBody.error === 'object' &&
          errorBody.error.data &&
          typeof errorBody.error.data === 'object'
            ? (errorBody.error.data as Record<string, unknown>).hint
            : undefined;
        if (typeof hint === 'string' && hint.trim().length > 0) {
          (error as any).hint = hint.trim();
        }
        throw error;
      }

      if (request.rawResponse) {
        // Suppress frequent logging for status checks
        if (!request.path.includes('claude-status') && !request.path.includes('/status')) {
          console.log(`✅ [API] ${request.method} ${request.path} via REST (raw response)`);
        }
        return response as unknown as T;
      }

      const result = await response.json();
      // Suppress frequent logging for status checks
      if (!request.path.includes('claude-status') && !request.path.includes('/status')) {
        console.log(`✅ [API] ${request.method} ${request.path} via REST:`, result);
      }
      return result;
    } catch (restError) {
      // Suppress console errors for known optional features with 404 errors
      const isOptionalFeature = this.isOptionalFeature(request.path);
      const is404Error = this.is404Error(restError);

      if (isOptionalFeature && is404Error) {
        console.warn(`⚠️ [API] Optional feature not available: ${request.path}`);
      } else {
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
  async streamChat(chatId: string, requestBody: any, agentId: string): Promise<any> {
    // Try IPC first if available
    if (this.isElectron()) {
      try {
        const electronAPI = window.electronAPI as any;
        if (electronAPI.invoke) {
          const result = await electronAPI.invoke('api', {
            method: 'POST',
            path: `/agents/${agentId}/send`,
            body: requestBody,
            params: { agentId },
          });
          console.log(`✅ [API] streamChat via IPC:`, result);
          return result;
        }
      } catch (ipcError) {
        console.warn(`⚠️ [API] streamChat IPC failed, falling back to REST:`, ipcError);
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
              } catch (parseError) {
                console.warn('Failed to parse SSE data:', line);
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
            console.log('⚠️ [API] No explicit done event; emitting synthetic completion');
            window.handleStreamData({ chatId, done: true });
          }
        } catch {}
      }

      console.log(`✅ [API] streamChat via REST completed`);
      return { success: true };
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
