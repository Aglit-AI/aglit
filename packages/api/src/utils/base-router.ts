import { ipcMain, webContents } from 'electron';
import { Request, Response, Router } from 'express';
import { csrfMiddleware } from '../middleware/csrf-middleware';
import { RouteDefinition, RouteRegistry } from './route-registry';

export type RouterMode = 'rest' | 'ipc' | 'both';

// RouteDefinition moved to route-registry.ts

export interface BaseRouterConfig {
  mode?: RouterMode;
  prefix: string; // Required prefix for router
  baseURL?: string;
  enableCSRF?: boolean; // Enable CSRF for REST endpoints (default: true for REST mode)
  enableRUM?: boolean; // Enable RUM tracking for IPC calls (default: true)
}

export class BaseRouter {
  private router: Router;
  private mode: RouterMode;
  private prefix: string;
  private baseURL: string;
  private enableCSRF: boolean;
  private enableRUM: boolean;
  // Use global route registry instead of instance-specific one

  constructor(config: BaseRouterConfig) {
    this.router = Router();
    this.mode = config.mode || 'ipc'; // Default to IPC-only for desktop app
    this.prefix = config.prefix;
    this.baseURL = config.baseURL || 'http://localhost:8081';

    // Enable CSRF by default if REST mode is enabled, unless explicitly disabled
    this.enableCSRF = config.enableCSRF !== undefined
      ? config.enableCSRF
      : (this.mode === 'rest' || this.mode === 'both');

    // Enable RUM tracking by default unless explicitly disabled
    this.enableRUM = config.enableRUM !== false;

    // Note: Global IPC handler registration moved to main.ts to prevent conflicts
  }

  /**
   * Register a route that can work with REST, IPC, or both
   */
  registerRoute(definition: RouteDefinition) {
    const { path, method, streaming, requireCSRF, handler } = definition;

    // Register REST endpoint
    if (this.mode === 'rest' || this.mode === 'both') {
      const expressMethod = method.toLowerCase() as 'get' | 'post' | 'put' | 'delete';

      // Ensure the router method exists
      if (!this.router || typeof this.router[expressMethod] !== 'function') {
        throw new Error(`Router method ${expressMethod} is not available. Router: ${this.router}`);
      }

      // Create middleware array
      const middlewares: any[] = [];

      // Add CSRF middleware if enabled globally for state-changing methods, unless explicitly disabled
      if (this.enableCSRF && !['GET', 'HEAD', 'OPTIONS'].includes(method) && requireCSRF !== false) {
        middlewares.push(csrfMiddleware);
      }

      if (streaming) {
        // Handle streaming endpoints with proper SSE headers
        this.router[expressMethod](path, ...middlewares, async (req: Request, res: Response) => {
          try {
            // Set up SSE headers BEFORE any other response operations
            res.setHeader('Content-Type', 'text/event-stream');
            res.setHeader('Cache-Control', 'no-cache');
            res.setHeader('Connection', 'keep-alive');
            res.setHeader('Access-Control-Allow-Origin', '*');
            res.setHeader('Access-Control-Allow-Headers', 'Cache-Control');
            res.status(200);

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
      RouteRegistry.getInstance().register(method, fullPath, definition);
    }
  }

  /**
   * Convert REST path and method to IPC channel name
   */
  private pathToIPCChannel(path: string, method: string): string {
    // Use simple method:path format for IPC channel names
    // Examples: GET:/, POST:/, GET:/:chatId, PUT:/:chatId/messages/:messageIndex
    return `${method}:${path}`;
  }

  private capitalize(str: string): string {
    if (!str) return str;
    return str.charAt(0).toUpperCase() + str.slice(1);
  }

  private createMockRequest(args: any, path: string): Request {
    // Extract path parameters based on common patterns
    const params: Record<string, string> = {};

    if (args.chatId) params.chatId = args.chatId;
    if (args.messageIndex !== undefined) params.messageIndex = args.messageIndex.toString();
    if (args.agentId) params.agentId = args.agentId;
    if (args.modelName) params.modelName = args.modelName;
    if (args.userId) params.userId = args.userId;

    return {
      params,
      body: args,
      query: args.query || {},
      headers: args.headers || {},
      method: 'POST', // Default for IPC calls
    } as Request;
  }

  private createMockResponse(event: any, streaming: boolean): Response {
    let result: any = null;
    let statusCode = 200;
    let headersSent = false;

    const mockResponse = {
      json: (data: any) => {
        result = data;
        return mockResponse;
      },
      status: (code: number) => {
        statusCode = code;
        return mockResponse;
      },
      setHeader: (name: string, value: string) => {
        // Headers are set but don't need to be stored for IPC
        return mockResponse;
      },
      write: (data: string) => {
        if (streaming && event && event.sender) {
          // Parse SSE data and send via IPC streaming
          const lines = data.split('\n');
          for (const line of lines) {
            if (line.startsWith('data: ')) {
              try {
                const jsonData = JSON.parse(line.slice(6));
                event.sender.send('chat-stream', jsonData);
              } catch (e) {
                console.warn('Failed to parse SSE data for IPC:', line, e);
              }
            }
          }
        }
        return mockResponse;
      },
      end: () => {
        return mockResponse;
      },
      getResult: () => {
        if (statusCode >= 400) {
          throw new Error(`HTTP ${statusCode}: ${result?.error || 'Unknown error'}`);
        }
        return result;
      },
      get headersSent() {
        return headersSent;
      }
    };

    return mockResponse as any;
  }

  /**
   * Register multiple routes at once
   */
  registerRoutes(definitions: RouteDefinition[]) {
    definitions.forEach(def => this.registerRoute(def));
  }

  /**
   * Get the Express router instance
   */
  getRouter(): Router {
    return this.router;
  }

  /**
   * Get the router configuration
   */
  getConfig() {
    return {
      mode: this.mode,
      prefix: this.prefix,
      baseURL: this.baseURL
    };
  }

  /**
   * Track IPC call as pseudo REST request for Cloudflare RUM
   */
  static trackIPCAsREST(channel: string, method: string, path: string, startTime: number, success: boolean, errorMessage?: string) {
    const endTime = performance.now();
    const duration = endTime - startTime;

    // Create pseudo URL for RUM tracking (use aglit.ai for Cloudflare Web Analytics)
    const baseURL = 'https://aglit.ai';
    const pseudoURL = `${baseURL}${path}`;

    // Determine pseudo HTTP status code based on error type
    let statusCode = 200;
    if (!success) {
      if (errorMessage?.includes('timeout')) {
        statusCode = 408; // Request Timeout
      } else if (errorMessage?.includes('not found') || errorMessage?.includes('ENOENT')) {
        statusCode = 404; // Not Found
      } else if (errorMessage?.includes('permission') || errorMessage?.includes('unauthorized')) {
        statusCode = 403; // Forbidden
      } else if (errorMessage?.includes('validation') || errorMessage?.includes('invalid')) {
        statusCode = 400; // Bad Request
      } else {
        statusCode = 500; // Internal Server Error
      }
    }

    const rumEvent = {
      type: 'ipc_to_rest',
      url: pseudoURL,
      method: method,
      ipcChannel: channel,
      duration: Math.round(duration), // Latency in milliseconds
      success: success,
      statusCode: statusCode, // Pseudo HTTP status code
      errorMessage: errorMessage || null,
      timestamp: Date.now(),
      userAgent: 'Electron-IPC/1.0',
      // Additional latency metrics
      latencyMetrics: {
        totalTime: Math.round(duration),
        connectTime: 0, // IPC has no connection time
        ttfb: Math.round(duration * 0.1), // Simulated "time to first byte"
        downloadTime: Math.round(duration * 0.9) // Simulated processing time
      }
    };

    // Send directly to Cloudflare analytics from backend
    BaseRouter.sendToCloudflareAnalytics(rumEvent);

    console.log(`📊 RUM: IPC ${channel} -> ${method} ${pseudoURL} (${duration.toFixed(2)}ms, ${statusCode}, ${success ? 'success' : 'error'})`);
  }

  /**
   * Send RUM data to Cloudflare Web Analytics RUM endpoint
   */
  static async sendToCloudflareAnalytics(event: any) {
    try {
      // Use navigator.sendBeacon format with simple key-value pairs
      const rumUrl = 'https://cloudflareinsights.com/cdn-cgi/rum';

      // Create form data like navigator.sendBeacon would send
      const formData = new URLSearchParams({
        // Basic page load info
        r: '', // referrer
        u: event.url, // URL
        t: '58c5226a19d348ce9239a22c628c4f9e', // token
        d: Date.now().toString(), // timestamp
        // Performance metrics
        plt: event.duration.toString(), // page load time
        dnt: '0', // do not track
        // Basic timings
        'timing.navigationStart': (event.timestamp - event.duration).toString(),
        'timing.loadEventEnd': event.timestamp.toString(),
        'timing.domContentLoadedEventEnd': (event.timestamp - Math.round(event.duration * 0.3)).toString()
      });

      const response = await fetch(rumUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Electron-Desktop',
          'Origin': 'https://aglit.ai',
          'Referer': 'https://aglit.ai/'
        },
        body: formData
      });

      console.log(`📊 RUM: Sent to Cloudflare RUM (${response.status}):`, event.url);

      if (response.status !== 200 && response.status !== 204) {
        const responseText = await response.text();
        console.log(`📊 RUM: Response body:`, responseText);
      }
    } catch (error) {
      console.debug('Failed to send RUM data to Cloudflare:', error);
    }
  }

  /**
   * Register generic IPC handler that routes calls based on method and path
   * Made static and public so it can be called once from main.ts
   */
  static registerGlobalIPCHandler() {
    const registry = RouteRegistry.getInstance();
    console.log(`🔍 [DEBUG] Attempting to register global IPC handler. Route count: ${registry.getRouteCount()}`);
    console.log(`🔍 [DEBUG] Available routes: ${registry.listRouteKeys().join(', ')}`);

    // Only register if we have routes (indicating IPC mode is being used)
    if (registry.getRouteCount() > 0) {
      // Remove any existing handler for 'api' to prevent conflicts
      try {
        ipcMain.removeHandler('api');
      } catch (error) {
        // Ignore errors if no handler was registered
      }

      ipcMain.handle('api', async (event, request: {
        method: string;
        path: string;
        body?: any;
        params?: Record<string, string>;
      }) => {
        const startTime = performance.now();
        let success = false;
        let errorMessage: string | undefined;

        try {
          // Substitute parameters in path
          let resolvedPath = request.path;
          if (request.params) {
            for (const [key, value] of Object.entries(request.params)) {
              resolvedPath = resolvedPath.replace(`:${key}`, value);
            }
          }

          // Find matching route and extract parameters from global registry
          const routeMatch = registry.getRouteWithParams(request.method, request.path);

          if (!routeMatch) {
            throw new Error(`No route found for ${request.method} ${request.path}`);
          }

          const { route, params } = routeMatch;

          // Create mock request/response with extracted parameters
          const mockReq = BaseRouter.createStaticMockRequest({ ...request, params }, resolvedPath);
          const mockRes = BaseRouter.createStaticMockResponse(event, route.streaming || false);

          // Execute handler
          await route.handler(mockReq, mockRes as any);

          success = true;

          // Track RUM for successful IPC call
          BaseRouter.trackIPCAsREST('api', request.method, request.path, startTime, true);

          if (route.streaming) {
            return { success: true, streaming: true };
          } else {
            return (mockRes as any).getResult();
          }
        } catch (error) {
          success = false;
          errorMessage = error instanceof Error ? error.message : String(error);

          console.error(`Global IPC handler failed for ${request.method} ${request.path}:`, error);

          // Track RUM for failed IPC call
          BaseRouter.trackIPCAsREST('api', request.method, request.path, startTime, false, errorMessage);

          throw error;
        }
      });

      console.log(`✅ Registered global IPC handler: 'api' with access to ${registry.getRouteCount()} routes`);
      console.log(`✅ Available routes: ${registry.listRouteKeys().join(', ')}`);
    } else {
      console.log(`⚠️ No routes registered in RouteRegistry - skipping IPC handler registration`);
    }
  }

  /**
   * Create mock request from generic API call
   */
  private createMockRequestFromGeneric(request: any, resolvedPath: string): Request {
    // Extract path parameters based on resolved path
    const params: Record<string, string> = request.params || {};

    return {
      params,
      body: request.body || {},
      query: {},
      headers: {},
      method: request.method,
      path: resolvedPath,
    } as Request;
  }

  /**
   * Static helper methods for global IPC handler
   */
  static createStaticMockRequest(request: any, resolvedPath: string): Request {
    const params: Record<string, string> = request.params || {};

    return {
      params,
      body: request.body || {},
      query: {},
      headers: {},
      method: request.method,
      path: resolvedPath,
    } as Request;
  }

  static createStaticMockResponse(event: any, streaming: boolean = false): any {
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
      getResult: () => {
        if (statusCode >= 400) {
          throw new Error(`HTTP ${statusCode}: ${result?.error || 'Unknown error'}`);
        }
        return result;
      },
      get headersSent() {
        return headersSent;
      }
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
