import { NativeHistoryAccessError } from '../services/provider/codex-session-history';
import { bindNativeHistoryIpcRequest, normalizeNativeHistorySelectors, projectNativeHistoryResponse } from '../middleware/native-history-routing';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { EventEmitter } from 'node:events';
import { Request, Response, Router } from 'express';
import { validateHeaderName, validateHeaderValue } from 'node:http';
import { canUseCustomerVmHostRoute, isCustomerVmOnlyHost } from '../middleware/customer-vm-host-boundary';

// Import ipcMain dynamically to support both Electron and standalone modes
let ipcMain: typeof import('electron').ipcMain | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  ipcMain = require('electron').ipcMain;
} catch {
  // Not running in Electron context (standalone API mode)
}
import { REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE, RUNTIME_API_ROUTE_DEFS, matchRoute } from '@aglit-ai/types';
import { container } from 'tsyringe';

import { customerGuestConsoleReceipt } from '../services/sdk/customer-guest-console-principal';
import { csrfMiddleware } from '../middleware/csrf-middleware';
import { RouteDefinition, RouteRegistry } from './route-registry';
import { markDesktopRendererRequest } from './desktop-renderer-request';
import { NativeExecutionAdmissionError, SystemSettingsService } from '../services/system-settings-service';
import {
  readHttpRouteAdmission,
  readRouteAdmission,
} from './route-admission';

export type RouterMode = 'rest' | 'ipc' | 'both';

// RouteDefinition moved to route-registry.ts

export interface BaseRouterConfig {
  mode?: RouterMode;
  prefix: string; // Required prefix for router
  baseURL?: string;
  enableCSRF?: boolean; // Enable CSRF for REST endpoints (default: true for REST mode)
  executionScopeDefault?: 'employee' | 'local-control';
  mergeParams?: boolean; // Merge params from parent router (for sub-routers)
}

const desktopSettingsRequests = new WeakSet<object>();
const nativeHistoryOperations = new Set([
  'getChat', 'stopChat', 'providerStreamPublic', 'sessionEventsStream',
  'queuePendingMessage', 'getPendingMessage', 'getSessionQueue', 'executeAgentTool',
  'approveToolPublic', 'rejectToolPublic',
  'answerCodexVoiceOffer', 'stopCodexVoiceCall', 'updateAgentMode', 'updateVoiceMode',
  'getSessionLiveStreams', 'startDesktopLiveStream', 'stopDesktopLiveStream',
  'getSessionAsset', 'getAgentSessionAsset', 'readSessionAsset',
]);


export class BaseRouter {
  private router: Router;
  private mode: RouterMode;
  private prefix: string;
  private baseURL: string;
  private enableCSRF: boolean;
  private executionScopeDefault: 'employee' | 'local-control';
  private has404Handler: boolean = false;
  // Use global route registry instead of instance-specific one

  constructor(config: BaseRouterConfig) {
    this.router = Router({ mergeParams: config.mergeParams ?? false });
    // Default to both IPC and REST mode for debugging
    this.mode = config.mode || 'both';
    this.prefix = config.prefix;
    this.baseURL = config.baseURL || 'http://localhost:8081';

    // Disable CSRF by default for now
    this.enableCSRF = config.enableCSRF !== undefined ? config.enableCSRF : false;

    this.executionScopeDefault = config.executionScopeDefault ?? 'employee';

    // Note: Global IPC handler registration moved to main.ts to prevent conflicts
  }

  /**
   * Register a route that can work with REST, IPC, or both
   */
  registerRoute(definition: RouteDefinition) {
    const streaming = definition.streaming === true;
    const executionScope = definition.executionScope ?? this.executionScopeDefault;
    if (!['employee', 'local-control'].includes(executionScope)) throw new Error('Invalid native execution scope');
    const normalizedDefinition: RouteDefinition = {
      ...definition,
      streaming,
      executionScope,
    };
    const { path, method, requireCSRF, handler } = normalizedDefinition;

    // Register REST endpoint
    if (this.mode === 'rest' || this.mode === 'both') {
      const expressMethod = method.toLowerCase() as 'get' | 'post' | 'put' | 'delete' | 'patch';

      // Ensure the router method exists
      if (!this.router || typeof this.router[expressMethod] !== 'function') {
        throw new Error(`Router method ${expressMethod} is not available. Router: ${this.router}`);
      }

      // Create middleware array
      const middlewares: any[] = [];
      // Match the registered route once. Incoming originalUrl also carries the
      // remote mount prefix and query, which are not part of the route pattern.
      const operation = matchRoute(method, `/${this.prefix}${path === '/' ? '' : path}`);
      if (operation && RUNTIME_API_ROUTE_DEFS[operation.operationId].desktopSettingsOnly) {
        middlewares.push((req: Request, res: Response, next: () => void) => {
          if (!customerGuestConsoleReceipt(req)) return res.status(403).json({ error: 'desktop_agent_settings_required' });
          next();
        });
      }

      // Add CSRF middleware if enabled globally for state-changing methods, unless explicitly disabled
      if (
        this.enableCSRF &&
        !['GET', 'HEAD', 'OPTIONS'].includes(method) &&
        requireCSRF !== false
      ) {
        middlewares.push(csrfMiddleware);
      }

      if (streaming) {
        // Handle streaming endpoints with proper SSE headers
        this.router[expressMethod](path, ...middlewares, async (req: Request, res: Response) => {
          try {
            this.applyCorsHeaders(req, res);
            if (!BaseRouter.admitNativeHostControl(req, res)) return;
            if (executionScope === 'employee' && !BaseRouter.isNativeHostControl(method, req.originalUrl || req.path)) await readHttpRouteAdmission(req, res, () =>
              container.resolve<SystemSettingsService>('SystemSettingsService').admitLocalExecution());
            if (req.aborted || res.destroyed || res.writableEnded) return;
            if (nativeHistoryOperations.has(operation?.operationId ?? '')) {
              await normalizeNativeHistorySelectors(req, container.resolve<FileStorageManager>('StorageManager'),
                (req as Request & { employeeId?: string }).employeeId, operation?.operationId);
              projectNativeHistoryResponse(req, res);
            }
            if (!res.headersSent) {
              this.applyCorsHeaders(req, res);
              const remoteEncryptionKey = (req as Request & { encryptionKey?: unknown })
                .encryptionKey;
              if (remoteEncryptionKey) {
                res.setHeader('X-Aglit-Encrypted', '1');
                const exposedHeaders = res.getHeader('Access-Control-Expose-Headers');
                const exposedHeaderValues =
                  typeof exposedHeaders === 'string'
                    ? exposedHeaders
                        .split(',')
                        .map(value => value.trim())
                        .filter(Boolean)
                    : [];
                const exposesEncryptedHeader = exposedHeaderValues.some(
                  value => value.toLowerCase() === 'x-aglit-encrypted'
                );
                if (!exposesEncryptedHeader) {
                  exposedHeaderValues.push('X-Aglit-Encrypted');
                  res.setHeader('Access-Control-Expose-Headers', exposedHeaderValues.join(', '));
                }
              }

              // Set up SSE headers BEFORE any other response operations
              res.setHeader('Content-Type', 'text/event-stream');
              res.setHeader('Cache-Control', 'no-cache, no-transform');
              res.setHeader('Connection', 'keep-alive');
              res.setHeader('X-Accel-Buffering', 'no');
              res.setHeader(
                'Access-Control-Allow-Headers',
                `Cache-Control, ${REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE}`
              );
              res.status(200);

              // Ensure headers are flushed immediately so clients start processing the stream
              if (typeof (res as any).flushHeaders === 'function') {
                (res as any).flushHeaders();
              } else if (typeof (res as any).flush === 'function') {
                // @ts-expect-error express typings do not include flush
                res.flush();
              } else {
                // Write an initial comment to force the socket to flush without affecting SSE parsers
                res.write(':\n\n');
              }
            }

            if (req.aborted || res.destroyed || res.writableEnded) return;
            await handler(req, res);
          } catch (error) {
            console.error(`Stream ${method} ${path} error:`, error);
            if (!res.headersSent) {
              res.status(error instanceof NativeHistoryAccessError ? 403 : error instanceof NativeExecutionAdmissionError ? 410 : 500).json({
                error: error instanceof NativeHistoryAccessError ? 'native_history_scope_denied' : error instanceof NativeExecutionAdmissionError ? error.code : 'Failed to stream data',
              });
            } else {
              res.end();
            }
          }
        });
      } else {
        // Handle regular REST endpoints
        this.router[expressMethod](path, ...middlewares, async (req: Request, res: Response) => {
          try {
            this.applyCorsHeaders(req, res);
            if (!BaseRouter.admitNativeHostControl(req, res)) return;
            if (executionScope === 'employee' && !BaseRouter.isNativeHostControl(method, req.originalUrl || req.path)) await readHttpRouteAdmission(req, res, () =>
              container.resolve<SystemSettingsService>('SystemSettingsService').admitLocalExecution());
            if (req.aborted || res.destroyed || res.writableEnded) return;
            if (nativeHistoryOperations.has(operation?.operationId ?? '')) {
              await normalizeNativeHistorySelectors(req, container.resolve<FileStorageManager>('StorageManager'),
                (req as Request & { employeeId?: string }).employeeId, operation?.operationId);
              projectNativeHistoryResponse(req, res);
            }
            await handler(req, res);
          } catch (error) {
            console.error(`${method} ${path} error:`, error);
            if (!res.headersSent) {
              res.status(error instanceof NativeHistoryAccessError ? 403 : error instanceof NativeExecutionAdmissionError ? 410 : 500).json({
                error: error instanceof NativeHistoryAccessError ? 'native_history_scope_denied' : error instanceof NativeExecutionAdmissionError ? error.code : 'Internal server error',
              });
            }
          }
        });
      }
    }

    // Store route in global registry for IPC handler
    if (this.mode === 'ipc' || this.mode === 'both') {
      // Apply prefix to path for IPC route registration
      let fullPath = path;
      if (this.prefix) {
        // Remove leading slash from path if present to avoid double slashes
        const cleanPath = path.startsWith('/') ? path.slice(1) : path;
        fullPath = `/${this.prefix}${cleanPath ? '/' + cleanPath : ''}`;

        // Normalize trailing slash - remove if path is just "/"
        if (fullPath.endsWith('/') && fullPath !== '/') {
          fullPath = fullPath.slice(0, -1);
        }
      }
      RouteRegistry.getInstance().register(method, fullPath, normalizedDefinition);
    }
  }

  private applyCorsHeaders(req: Request, res: Response): void {
    if (res.headersSent) {
      return;
    }

    const origin =
      typeof (req as any).get === 'function'
        ? (req as any).get('Origin')
        : (((req as any)?.headers?.origin as string | undefined) ??
          ((req as any)?.headers?.Origin as string | undefined));
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    } else if (this.baseURL) {
      res.setHeader('Access-Control-Allow-Origin', this.baseURL);
    }
    res.setHeader(
      'Access-Control-Allow-Headers',
      `Cache-Control, ${REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE}`
    );
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Expose-Headers', 'X-Aglit-Encrypted');
  }

  /**
   * Register multiple routes at once
   */
  registerRoutes(definitions: RouteDefinition[]) {
    definitions.forEach(def => this.registerRoute(def));
  }

  /**
   * Get the raw Express router instance without adding 404 handler.
   * Use this when you need to mount sub-routers or add middleware before finalizing routes.
   */
  getRawRouter(): Router {
    return this.router;
  }

  /**
   * Add 404 handler to the router.
   * Only adds once - safe to call multiple times.
   */
  add404Handler(): void {
    if (this.has404Handler) return; // Prevent adding multiple 404 handlers
    this.has404Handler = true;
    this.router.use((req: Request, res: Response) => {
      console.log(`❌ [404] ${req.method} ${req.path}`);

      res.status(404).json({
        error: 'not_found',
        message: `Route not found: ${req.method} ${req.path}`,
        prefix: this.prefix,
      });
    });
  }

  /**
   * Get the Express router instance with 404 handler added.
   * Call this only when you're done adding all routes and sub-routers.
   */
  getRouter(): Router {
    this.add404Handler();
    return this.router;
  }

  /**
   * Get the router configuration
   */
  getConfig() {
    return {
      mode: this.mode,
      prefix: this.prefix,
      baseURL: this.baseURL,
    };
  }

  /**
   * Register generic IPC handler that routes calls based on method and path
   * Made static and public so it can be called once from main.ts
   */
  static registerGlobalIPCHandler(ownsSettingsFrame?: (contents: any, frame: any) => boolean) {
    // Skip IPC registration if not in Electron (standalone API mode)
    if (!ipcMain) {
      console.log('[API] Skipping IPC handler registration (standalone mode)');
      return;
    }

    const registry = RouteRegistry.getInstance();

    // Only register if we have routes (indicating IPC mode is being used)
    if (registry.getRouteCount() > 0) {
      // Remove any existing handler for 'api' to prevent conflicts
      try {
        ipcMain.removeHandler('api');
      } catch (error) {
        // Ignore errors if no handler was registered
      }

      ipcMain.handle(
        'api',
        async (
          event,
          request: {
            method: string;
            path: string;
            body?: any;
            params?: Record<string, string>;
            headers?: Record<string, string>;
          }
        ) => {
          try {
            const matched = matchRoute(request.method, BaseRouter.normalizeIpcRequestPath(request.path).split('?')[0]);
            if (matched && RUNTIME_API_ROUTE_DEFS[matched.operationId].desktopSettingsOnly) {
              if (!ownsSettingsFrame?.(event.sender, event.senderFrame))
                throw new Error('Change Anywhere Access in local user settings.');
              desktopSettingsRequests.add(request);
            }
            if (request.path.includes('tools/execute')) {
              const toolName = (request.body?.params?.name as string) || 'unknown';
              console.log(
                `🔧 [IPC] Handling tool execution via IPC: ${toolName} on ${request.path}`
              );
            }
            const args = request.body?.params?.arguments;
            const sessionId = request.body?.context?.sessionId;
            const employeeId = request.body?.context?.employeeId;
            let review: Awaited<ReturnType<typeof import('../services/sdk/native-access-review').prepareNativeAccessReview>> | undefined;
            if (process.argv.includes('--computer-use') && matched?.operationId === 'executeAgentTool' &&
                request.body?.params?.name === 'p1_system' && args?.__userInitiated === true &&
                Object.keys(args).every(key => ['action', '__userInitiated', 'x_aglit_ai_risk_score',
                  'x_aglit_ai_approval_request', 'x_aglit_ai_tool_reason'].includes(key)) &&
                args.x_aglit_ai_risk_score === 85 && typeof sessionId === 'string' &&
                /^[a-f0-9-]{36}$/i.test(sessionId) && typeof employeeId === 'string' &&
                (args.action === 'enable_anywhere_access' || args.action === 'disable_anywhere_access') &&
                ownsSettingsFrame?.(event.sender, event.senderFrame)) {
              const frame = event.senderFrame;
              const { prepareNativeAccessReview } = await import('../services/sdk/native-access-review');
              review = await prepareNativeAccessReview(event.sender, () => ownsSettingsFrame(event.sender, frame),
                employeeId, sessionId, args.action === 'enable_anywhere_access');
            }
            // Only the app window's own top frame speaks for the person at the keyboard.
            const renderer = Boolean(event.senderFrame) && event.senderFrame === event.sender.mainFrame;
            const result = await BaseRouter.handleApiRequest(request, { isIpc: true, review, renderer });
            if (request.path.includes('tools/execute')) {
              console.log(`✅ [IPC] Tool execution completed for path: ${request.path}`);
            }
            return result;
          } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            const isExpectedSubscriptionAuthError =
              (request.path.startsWith('/subscriptions/status') ||
                request.path.startsWith('/subscriptions/receipts')) &&
              request.method === 'GET' &&
              (errorMessage.includes('HTTP 401') ||
                errorMessage.includes('ACCESS_TOKEN_EXPIRED') ||
                errorMessage.includes('Authentication required') ||
                errorMessage.includes('Unauthorized'));
            if (!isExpectedSubscriptionAuthError) {
              console.error(
                `❌ [IPC] Global IPC handler failed for ${request.method} ${request.path}:`,
                error
              );
            }
            if (isExpectedSubscriptionAuthError) {
              return {
                __aglitExpectedIpcError: true,
                status: 401,
                message: errorMessage,
                code: errorMessage.includes('ACCESS_TOKEN_EXPIRED')
                  ? 'ACCESS_TOKEN_EXPIRED'
                  : 'AUTHENTICATION_REQUIRED',
              };
            }
            throw error;
          }
        }
      );
    }
  }

  static async handleApiRequest(
    request: {
      method: string;
      path: string;
      body?: any;
      params?: Record<string, string>;
      headers?: Record<string, string>;
    },
    options?: { isIpc?: boolean; allowError?: boolean; signal?: AbortSignal; renderer?: boolean;
      review?: Awaited<ReturnType<typeof import('../services/sdk/native-access-review').prepareNativeAccessReview>> }
  ): Promise<any> {
    if (!canUseCustomerVmHostRoute(request.method, request.path))
      throw Object.assign(new Error('Run employee chats and computer tools inside your VM.'), { status: 403, code: 'customer_host_vm_only' });
    const registry = RouteRegistry.getInstance();

    // Parse query parameters from path
    let resolvedPath = BaseRouter.normalizeIpcRequestPath(request.path);
    const queryParams: Record<string, any> = {};

    if (resolvedPath.includes('?')) {
      const [pathPart, queryString] = resolvedPath.split('?');
      resolvedPath = pathPart;

      // Parse query string
      const queryPairs = queryString.split('&');
      for (const pair of queryPairs) {
        const [key, value] = pair.split('=');
        queryParams[decodeURIComponent(key)] = decodeURIComponent(value);
      }
    }

    // Substitute parameters in path
    if (request.params) {
      for (const [key, value] of Object.entries(request.params)) {
        resolvedPath = resolvedPath.replace(`:${key}`, value);
      }
    }

    // Find matching route and extract parameters from global registry
    // Use the resolved path to find the route pattern and extract parameters
    const routeMatch = registry.getRouteWithParams(request.method, resolvedPath);

    if (!routeMatch) {
      console.error(
        `❌ [IPC] No route found for ${request.method} ${request.path}. Available routes:`,
        registry.listRouteKeys()
      );
      throw new Error(`No route found for ${request.method} ${request.path}`);
    }

    const matched = matchRoute(request.method, resolvedPath);
    if (matched && RUNTIME_API_ROUTE_DEFS[matched.operationId].desktopSettingsOnly &&
        (!options?.isIpc || !desktopSettingsRequests.delete(request)))
      throw new Error('Change this setting in the original application window.');

    const { route, params } = routeMatch;
    const enrichedRequest = options?.isIpc ? { ...request, isIpc: true } : request;

    if (route.executionScope !== 'local-control' && !BaseRouter.isNativeHostControl(request.method, resolvedPath)) await readRouteAdmission(() =>
      container.resolve<SystemSettingsService>('SystemSettingsService').admitLocalExecution());

    // Create mock request/response with extracted parameters and query params
    const mockReq = BaseRouter.createStaticMockRequest(
      { ...enrichedRequest, params },
      resolvedPath,
      queryParams
    );
    const mockRes = BaseRouter.createStaticMockResponse(undefined, route.streaming || false);
    if (options?.isIpc) bindNativeHistoryIpcRequest(mockReq);
    if (options?.isIpc && options.renderer) markDesktopRendererRequest(mockReq);
    if (options?.review) {
      const { nativeAccessReviews } = await import('../services/sdk/native-access-review');
      nativeAccessReviews.set(mockReq, options.review);
    }

    const operation = options?.isIpc ? matchRoute(request.method, resolvedPath)?.operationId : undefined;
    if (operation === 'getAgentDevices' || operation === 'attachAgentDevice') {
      const { admitNativeAgentDeviceSettings } = await import('../routers/agent-device-settings-handlers');
      await admitNativeAgentDeviceSettings(mockReq);
    }

    if (['getAgentFolderSync', 'configureAgentFolderSync', 'runAgentFolderSync', 'exchangeFolderSync'].includes(operation ?? '')) {
      const { admitNativeFolderSync } = await import('../routers/agent-folder-sync-handlers');
      await admitNativeFolderSync(mockReq, container.resolve<FileStorageManager>('StorageManager'));
    }

    // In-process native calls have the same cancellation lifetime as HTTP requests.
    // The signal is a host option, never caller-supplied tool metadata.
    const requestEvents = new EventEmitter();
    const aborted = () => {
      (mockReq as any).aborted = true;
      (mockRes as any).destroyed = true;
      requestEvents.emit('aborted');
    };
    if (options?.signal) {
      mockReq.once = requestEvents.once.bind(requestEvents) as any;
      mockReq.removeListener = requestEvents.removeListener.bind(requestEvents) as any;
      options.signal.addEventListener('abort', aborted, { once: true });
    }
    try {
      if (options?.signal?.aborted) throw new Error('Tool request cancelled');
      if (nativeHistoryOperations.has(matched?.operationId ?? '')) {
        await normalizeNativeHistorySelectors(mockReq, container.resolve<FileStorageManager>('StorageManager'),
          (mockReq as Request & { employeeId?: string }).employeeId, matched?.operationId);
        projectNativeHistoryResponse(mockReq, mockRes as any);
      }
      await route.handler(mockReq, mockRes as any);
      if (options?.signal?.aborted) throw new Error('Tool request cancelled');
    } finally {
      options?.signal?.removeEventListener('abort', aborted);
      requestEvents.removeAllListeners();
    }

    if (route.streaming) {
      return { success: true, streaming: true };
    }

    const result = mockRes as any;
    if (options?.allowError) {
      return {
        statusCode: typeof result.getStatusCode === 'function' ? result.getStatusCode() : 200,
        body: typeof result.getRawResult === 'function' ? result.getRawResult() : undefined,
      };
    }
    return result.getResult();
  }

  private static isNativeHostControl(method: string, path: string): boolean {
    return isCustomerVmOnlyHost() && canUseCustomerVmHostRoute(method, path);
  }

  private static admitNativeHostControl(req: Request, res: Response): boolean {
    if (canUseCustomerVmHostRoute(req.method, req.originalUrl || req.path)) return true;
    res.status(403).json({ error: 'customer_host_vm_only', message: 'Run employee chats and computer tools inside your VM.' });
    return false;
  }

  private static normalizeIpcRequestPath(rawPath: string): string {
    if (!rawPath) {
      return rawPath;
    }

    const normalizePrefixedPath = (value: string): string =>
      value.replace(
        /^\/remote-access\/(?:(?:user|public|workspace|workspaces)\/api|api)(?=\/|$)/,
        ''
      );

    try {
      if (rawPath.startsWith('http://') || rawPath.startsWith('https://')) {
        const url = new URL(rawPath);
        const normalizedPathname = normalizePrefixedPath(url.pathname);
        const query = url.search || '';
        return `${normalizedPathname}${query}`;
      }
    } catch {
      // Fall through to string normalization.
    }

    const [pathPart, queryString] = rawPath.split('?', 2);
    const normalizedPath = normalizePrefixedPath(pathPart);
    return queryString ? `${normalizedPath}?${queryString}` : normalizedPath;
  }

  /**
   * Static helper methods for global IPC handler
   */
  static createStaticMockRequest(
    request: any,
    resolvedPath: string,
    queryParams: Record<string, any> = {}
  ): Request {
    const params: Record<string, string> = request.params || {};
    let body = request.body || {};
    let file: any = undefined;

    // Handle FormData conversion from IPC
    if (body._formData) {
      const formData: any = {};
      for (const [key, entry] of Object.entries(body._formData)) {
        const field = entry as any;
        if (field.type === 'file') {
          // Convert base64 back to Buffer
          const buffer = Buffer.from(field.data, 'base64');
          const fileObj = {
            buffer,
            originalname: field.filename,
            mimetype: field.mimetype,
            size: buffer.length,
          };

          // Set as file property for multer compatibility
          if (key === 'audio') {
            file = fileObj;
          }
          formData[key] = fileObj;
        } else {
          formData[key] = field.data;
        }
      }
      body = formData;
    }

    const headers =
      request.headers && typeof request.headers === 'object' ? { ...request.headers } : {};

    return {
      params,
      body,
      query: queryParams,
      headers,
      method: request.method,
      path: resolvedPath,
      file, // Add file property for multer
      ...(request.isIpc === true ? { isIpc: true } : {}),
    } as Request;
  }

  static createStaticMockResponse(_event: any, streaming: boolean = false): any {
    let result: any = null;
    let statusCode = 200;
    let headersSent = false;
    const headers = new Map<string, number | string | readonly string[]>();

    const assertHeadersWritable = () => {
      if (headersSent) {
        throw Object.assign(new Error('Cannot modify headers after they are sent'), {
          code: 'ERR_HTTP_HEADERS_SENT',
        });
      }
    };

    const mockResponse = {
      setHeader: (name: string, value: number | string | readonly string[]) => {
        assertHeadersWritable();
        validateHeaderName(name);
        validateHeaderValue(name, String(value));
        headers.set(name.toLowerCase(), Array.isArray(value) ? [...value] : value);
        return mockResponse;
      },
      getHeader: (name: string) => headers.get(name.toLowerCase()),
      getHeaders: () => Object.assign(Object.create(null), Object.fromEntries(headers)),
      getHeaderNames: () => [...headers.keys()],
      hasHeader: (name: string) => headers.has(name.toLowerCase()),
      removeHeader: (name: string) => {
        assertHeadersWritable();
        headers.delete(name.toLowerCase());
      },
      status: (code: number) => {
        statusCode = code;
        return mockResponse;
      },
      json: (data: any) => {
        result = data;
        headersSent = true;
        return mockResponse;
      },
      send: (data: any) => {
        result = data;
        headersSent = true;
        return mockResponse;
      },
      write: (chunk: string) => {
        headersSent = true;
        if (streaming) {
          // For streaming responses, just log the chunk
          console.log(`[IPC Stream] ${chunk}`);
        }
        return mockResponse;
      },
      end: () => {
        headersSent = true;
        return mockResponse;
      },
      sendFile: (
        filePath: string,
        options?: { root?: string; headers?: Record<string, string> },
        callback?: (err?: Error) => void
      ) => {
        try {
          const fs = require('fs');
          const path = require('path');
          const fullPath = options?.root ? path.join(options.root, filePath) : filePath;
          if (!fs.existsSync(fullPath)) {
            const error = new Error(`File not found: ${fullPath}`) as any;
            error.status = 404;
            if (callback) callback(error);
            else throw error;
            return mockResponse;
          }
          const content = fs.readFileSync(fullPath);
          result = {
            _file: true,
            path: fullPath,
            content: content.toString('base64'),
            headers: options?.headers,
          };
          headersSent = true;
          if (callback) callback();
        } catch (err: any) {
          if (callback) callback(err);
          else throw err;
        }
        return mockResponse;
      },
      getResult: () => {
        if (statusCode >= 400) {
          // Handle different error formats: string, { message } object, or nested { error: { message } }
          let errorMessage = 'Unknown error';
          if (typeof result?.error === 'string') {
            errorMessage = result.error;
          } else if (typeof result?.error?.message === 'string') {
            errorMessage = result.error.message;
          } else if (typeof result?.message === 'string') {
            errorMessage = result.message;
          } else if (result?.error) {
            // Fallback: try to stringify the error object
            try {
              errorMessage = JSON.stringify(result.error);
            } catch {
              errorMessage = String(result.error);
            }
          }
          throw new Error(`HTTP ${statusCode}: ${errorMessage}`);
        }
        return result;
      },
      getStatusCode: () => statusCode,
      getRawResult: () => result,
      get headersSent() {
        return headersSent;
      },
    };

    return mockResponse;
  }

  /**
   * Get route registry instance for debugging
   */
  static getRegistry(): RouteRegistry {
    return RouteRegistry.getInstance();
  }

}
