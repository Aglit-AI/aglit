import { Request, Response, Router } from 'express';
import { canUseCustomerVmHostRoute } from '../middleware/customer-vm-host-boundary';

// Import ipcMain dynamically to support both Electron and standalone modes
let ipcMain: typeof import('electron').ipcMain | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  ipcMain = require('electron').ipcMain;
} catch {
  // Not running in Electron context (standalone API mode)
}
import { REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE } from '@aglit-ai/types';
import { container } from 'tsyringe';

import { csrfMiddleware } from '../middleware/csrf-middleware';
import { RouteDefinition, RouteRegistry } from './route-registry';
import { SystemSettingsService } from '../services/system-settings-service';
import {
  readHttpRouteAdmission,
  readRouteAdmission,
  RouteAdmissionTimeoutError,
} from './route-admission';

export type RouterMode = 'rest' | 'ipc' | 'both';

// RouteDefinition moved to route-registry.ts

export interface BaseRouterConfig {
  mode?: RouterMode;
  prefix: string; // Required prefix for router
  baseURL?: string;
  enableCSRF?: boolean; // Enable CSRF for REST endpoints (default: true for REST mode)
  vmProxyDefault?: boolean; // Default VM proxy behavior
  mergeParams?: boolean; // Merge params from parent router (for sub-routers)
}

export class BaseRouter {
  private router: Router;
  private mode: RouterMode;
  private prefix: string;
  private baseURL: string;
  private enableCSRF: boolean;
  private vmProxyDefault: boolean;
  private has404Handler: boolean = false;
  private static readonly VM_PROXY_HEADER = 'x-aglit-vm-proxy';
  // Use global route registry instead of instance-specific one

  constructor(config: BaseRouterConfig) {
    this.router = Router({ mergeParams: config.mergeParams ?? false });
    // Default to both IPC and REST mode for debugging
    this.mode = config.mode || 'both';
    this.prefix = config.prefix;
    this.baseURL = config.baseURL || 'http://localhost:8081';

    // Disable CSRF by default for now
    this.enableCSRF = config.enableCSRF !== undefined ? config.enableCSRF : false;

    this.vmProxyDefault = config.vmProxyDefault ?? true;

    // Note: Global IPC handler registration moved to main.ts to prevent conflicts
  }

  /**
   * Register a route that can work with REST, IPC, or both
   */
  registerRoute(definition: RouteDefinition) {
    const streaming = definition.streaming === true;
    const routeShouldProxy = (definition.vmProxy ?? this.vmProxyDefault) && !streaming;
    const normalizedDefinition: RouteDefinition = {
      ...definition,
      streaming,
      vmProxy: routeShouldProxy,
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
              res.status(500).json({ error: 'Failed to stream data' });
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
            if (routeShouldProxy && (await this.proxyToVmIfNeeded(req, res))) {
              return;
            }
            if (req.aborted || res.destroyed || res.writableEnded) return;
            await handler(req, res);
          } catch (error) {
            console.error(`${method} ${path} error:`, error);
            if (!res.headersSent) {
              res.status(500).json({ error: 'Internal server error' });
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
  static registerGlobalIPCHandler() {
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
          _event,
          request: {
            method: string;
            path: string;
            body?: any;
            params?: Record<string, string>;
            headers?: Record<string, string>;
          }
        ) => {
          try {
            if (request.path.includes('tools/execute')) {
              const toolName = (request.body?.params?.name as string) || 'unknown';
              console.log(
                `🔧 [IPC] Handling tool execution via IPC: ${toolName} on ${request.path}`
              );
            }
            const result = await BaseRouter.handleApiRequest(request, { isIpc: true });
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
    options?: { isIpc?: boolean; allowError?: boolean }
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

    const { route, params } = routeMatch;
    const enrichedRequest = options?.isIpc ? { ...request, isIpc: true } : request;

    if (route.vmProxy === true && !route.streaming) {
      const proxied = await BaseRouter.proxyIpcToVmIfNeeded(
        enrichedRequest,
        resolvedPath,
        queryParams
      );
      if (proxied.handled) {
        return proxied.result;
      }
    }

    // Create mock request/response with extracted parameters and query params
    const mockReq = BaseRouter.createStaticMockRequest(
      { ...enrichedRequest, params },
      resolvedPath,
      queryParams
    );
    const mockRes = BaseRouter.createStaticMockResponse(undefined, route.streaming || false);

    // Execute handler
    await route.handler(mockReq, mockRes as any);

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

    const mockResponse = {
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
        if (streaming) {
          // For streaming responses, just log the chunk
          console.log(`[IPC Stream] ${chunk}`);
        }
        return mockResponse;
      },
      end: () => {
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

  private static async proxyIpcToVmIfNeeded(
    request: {
      method: string;
      path: string;
      body?: any;
      headers?: Record<string, any>;
    },
    resolvedPath: string,
    queryParams: Record<string, any>
  ): Promise<{ handled: boolean; result?: any }> {
    try {
      const incomingHeaders = request.headers || {};
      const proxyHeader =
        incomingHeaders[BaseRouter.VM_PROXY_HEADER] ??
        incomingHeaders[BaseRouter.VM_PROXY_HEADER.toLowerCase() as keyof typeof incomingHeaders];
      if (proxyHeader) {
        return { handled: false };
      }

      const systemSettingsService = container.resolve<SystemSettingsService>(SystemSettingsService);
      const settings = await readRouteAdmission(() => systemSettingsService.getSettings());
      if (settings.runInVirtualMachine !== true) {
        return { handled: false };
      }

      const forwardPort = settings.vmExecutionConfig?.localForwardPort;
      if (typeof forwardPort !== 'number' || !Number.isInteger(forwardPort) || forwardPort < 1 || forwardPort > 65535) {
        throw new Error('HTTP 503: The selected VM transport is unavailable. Restore its original connection before retrying.');
      }

      let targetPath = request.path || resolvedPath;
      if (!request.path && queryParams && Object.keys(queryParams).length > 0) {
        const search = new URLSearchParams();
        for (const [key, value] of Object.entries(queryParams)) {
          if (value === undefined || value === null) {
            continue;
          }
          if (Array.isArray(value)) {
            value.forEach(v => search.append(key, String(v)));
          } else {
            search.append(key, String(value));
          }
        }
        targetPath = `${resolvedPath}?${search.toString()}`;
      }
      const targetUrl = new URL(targetPath, `http://127.0.0.1:${forwardPort}`).toString();

      const outgoingHeaders: Record<string, string> = {};
      for (const [key, value] of Object.entries(incomingHeaders)) {
        if (value === undefined || value === null) {
          continue;
        }
        const lowerKey = key.toLowerCase();
        if (lowerKey === 'content-length') {
          continue;
        }
        if (typeof value === 'string') {
          outgoingHeaders[key] = value;
        } else if (Array.isArray(value)) {
          outgoingHeaders[key] = value.join(', ');
        } else {
          outgoingHeaders[key] = String(value);
        }
      }
      outgoingHeaders[BaseRouter.VM_PROXY_HEADER] = '1';

      let body: BodyInit | undefined;
      const hasBody =
        request.body !== undefined &&
        request.body !== null &&
        (typeof request.body !== 'object' || Object.keys(request.body).length > 0);

      if (hasBody) {
        if (request.body && typeof request.body === 'object' && request.body._formData) {
          const form = new FormData();
          for (const [key, entry] of Object.entries(request.body._formData)) {
            const field = entry as any;
            if (field.type === 'file') {
              const buffer = Buffer.from(field.data, 'base64');
              const blob = new Blob([buffer], {
                type: field.mimetype || 'application/octet-stream',
              });
              form.append(key, blob, field.filename || 'upload');
            } else {
              form.append(key, field.data ?? '');
            }
          }
          body = form as any;
          delete outgoingHeaders['content-type'];
          delete outgoingHeaders['Content-Type'];
        } else {
          const headerKey =
            'content-type' in outgoingHeaders
              ? 'content-type'
              : 'Content-Type' in outgoingHeaders
                ? 'Content-Type'
                : undefined;
          const declaredContentType = headerKey ? outgoingHeaders[headerKey] : undefined;
          const fallbackContentType =
            declaredContentType || (typeof request.body === 'object' ? 'application/json' : '');

          if (!declaredContentType && fallbackContentType) {
            outgoingHeaders['content-type'] = fallbackContentType;
          }

          const activeContentType =
            declaredContentType ||
            outgoingHeaders['content-type'] ||
            outgoingHeaders['Content-Type'];

          if (
            activeContentType &&
            activeContentType.includes('application/json') &&
            typeof request.body === 'object'
          ) {
            body = JSON.stringify(request.body);
          } else {
            body = request.body as any;
          }
        }
      }

      const response = await fetch(targetUrl, {
        method: request.method,
        headers: outgoingHeaders,
        body,
      });

      const contentType = response.headers.get('content-type') || '';
      if (response.status === 204 || response.status === 205) {
        return { handled: true, result: null };
      }

      if (contentType.includes('application/json')) {
        const json = await response.json();
        if (response.status >= 400) {
          const errorMessage = json?.error || json?.message || json?.reason || JSON.stringify(json);
          throw new Error(`HTTP ${response.status}: ${errorMessage}`);
        }
        return { handled: true, result: json };
      }

      const buffer = Buffer.from(await response.arrayBuffer());
      if (response.status >= 400) {
        throw new Error(`HTTP ${response.status}: ${buffer.toString()}`);
      }

      return { handled: true, result: buffer };
    } catch (error) {
      console.error('❌ [BaseRouter] VM proxy attempt failed (IPC):', error);
      if (error instanceof Error && error.message.startsWith('HTTP')) {
        throw error;
      }

      throw new Error(
        'HTTP 502: Unable to reach the VM agent. Ensure the VM is running with the Aglit AI desktop app active, then try again.'
      );
    }
  }

  private async proxyToVmIfNeeded(req: Request, res: Response): Promise<boolean> {
    try {
      const proxyHeader =
        req.headers[BaseRouter.VM_PROXY_HEADER] ??
        req.headers[BaseRouter.VM_PROXY_HEADER.toLowerCase() as keyof typeof req.headers];
      if (proxyHeader) {
        return false;
      }

      const systemSettingsService = container.resolve<SystemSettingsService>(SystemSettingsService);
      const settings = await readHttpRouteAdmission(req, res, () =>
        systemSettingsService.getSettings()
      );
      if (req.aborted || res.destroyed || res.writableEnded) return true;
      if (settings.runInVirtualMachine !== true) {
        return false;
      }

      const forwardPort = settings.vmExecutionConfig?.localForwardPort;
      if (typeof forwardPort !== 'number' || !Number.isInteger(forwardPort) || forwardPort < 1 || forwardPort > 65535) {
        res.status(503).json({ error: 'The selected VM transport is unavailable. Restore its original connection before retrying.' });
        return true;
      }

      const pathCandidate =
        (typeof req.originalUrl === 'string' && req.originalUrl) ||
        (typeof req.url === 'string' && req.url) ||
        (typeof (req as any).path === 'string' && (req as any).path) ||
        '/';
      const targetUrl = new URL(pathCandidate, `http://127.0.0.1:${forwardPort}`).toString();

      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(req.headers)) {
        if (typeof value === 'string') {
          headers[key] = value;
        } else if (Array.isArray(value)) {
          headers[key] = value.join(', ');
        }
      }
      headers[BaseRouter.VM_PROXY_HEADER] = '1';

      let body: BodyInit | undefined;
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        if (req.body && Object.keys(req.body).length > 0) {
          headers['content-type'] = headers['content-type'] || 'application/json';
          body = headers['content-type'].includes('application/json')
            ? JSON.stringify(req.body)
            : (req.body as any);
        }
      }

      const response = await fetch(targetUrl, {
        method: req.method,
        headers,
        body,
      });

      // Mirror status and headers
      res.status(response.status);
      response.headers.forEach((value, key) => {
        const lowerKey = key.toLowerCase();
        if (
          lowerKey === 'content-length' ||
          lowerKey === 'access-control-allow-origin' ||
          lowerKey === 'access-control-allow-credentials' ||
          lowerKey === 'access-control-allow-headers' ||
          lowerKey === 'access-control-allow-methods' ||
          lowerKey === 'vary'
        ) {
          return;
        }
        res.setHeader(key, value);
      });

      if (response.status === 204 || response.body === null) {
        res.end();
        return true;
      }

      if ((response.headers.get('content-type') || '').includes('application/json')) {
        const json = await response.json();
        res.json(json);
      } else {
        const buffer = Buffer.from(await response.arrayBuffer());
        res.send(buffer);
      }

      return true;
    } catch (error) {
      if (req.aborted || res.destroyed || res.writableEnded) return true;
      console.error('❌ [BaseRouter] VM proxy attempt failed:', error);
      res.status(502).json({
        success: false,
        error:
          error instanceof RouteAdmissionTimeoutError
            ? error.message
            : 'Unable to reach the VM agent. Ensure the VM is running with the Aglit AI desktop app active, then try again.',
      });
      return true;
    }
  }
}
