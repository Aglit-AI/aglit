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
}

export class BaseRouter {
  private router: Router;
  private mode: RouterMode;
  private prefix: string;
  private baseURL: string;
  private enableCSRF: boolean;
  // Use global route registry instead of instance-specific one

  constructor(config: BaseRouterConfig) {
    this.router = Router();
    // Auto-detect mode based on environment: 'both' in dev, 'ipc' in production
    this.mode = config.mode || (process.env.NODE_ENV === 'development' ? 'both' : 'ipc');
    this.prefix = config.prefix;
    this.baseURL = config.baseURL || 'http://localhost:8081';

    // Disable CSRF by default for now
    this.enableCSRF = config.enableCSRF !== undefined
      ? config.enableCSRF
      : false;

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
    // Add 404 handler for debugging missing routes
    this.router.use('*', (req: Request, res: Response) => {
      console.log(`❌ [BaseRouter 404] Route not found - Prefix: ${this.prefix}, Method: ${req.method}, Path: ${req.path}, URL: ${req.url}`);
      // Headers logging temporarily disabled
      // console.log(`❌ [BaseRouter 404] Headers:`, {
      //   host: req.get('host'),
      //   'user-agent': req.get('user-agent'),
      //   authorization: req.get('authorization') ? 'Bearer ***' : 'none'
      // });

      res.status(404).json({
        error: 'not_found',
        message: `Route not found: ${req.method} ${req.path}`,
        prefix: this.prefix
      });
    });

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

        try {
          // Substitute parameters in path
          let resolvedPath = request.path;
          if (request.params) {
            for (const [key, value] of Object.entries(request.params)) {
              resolvedPath = resolvedPath.replace(`:${key}`, value);
            }
          }

          // Find matching route and extract parameters from global registry
          // Use the resolved path to find the route pattern and extract parameters
          const routeMatch = registry.getRouteWithParams(request.method, resolvedPath);

          if (!routeMatch) {
            throw new Error(`No route found for ${request.method} ${request.path}`);
          }

          const { route, params } = routeMatch;

          // Create mock request/response with extracted parameters
          const mockReq = BaseRouter.createStaticMockRequest({ ...request, params }, resolvedPath);
          const mockRes = BaseRouter.createStaticMockResponse(event, route.streaming || false);

          // Execute handler
          await route.handler(mockReq, mockRes as any);

          if (route.streaming) {
            return { success: true, streaming: true };
          } else {
            return (mockRes as any).getResult();
          }
        } catch (error) {
          console.error(`Global IPC handler failed for ${request.method} ${request.path}:`, error);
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
