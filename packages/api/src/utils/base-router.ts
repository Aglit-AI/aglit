import { Router, Request, Response } from 'express';
import { ipcMain } from 'electron';

export type RouterMode = 'rest' | 'ipc' | 'both';

export interface RouteDefinition {
  path: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  ipcChannel?: string;
  streaming?: boolean;
  handler: (req: Request, res: Response) => Promise<any>;
}

export interface BaseRouterConfig {
  mode?: RouterMode;
  prefix?: string;
  baseURL?: string;
}

export class BaseRouter {
  private router: Router;
  private mode: RouterMode;
  private prefix: string;
  private baseURL: string;

  constructor(config: BaseRouterConfig = {}) {
    this.router = Router();
    this.mode = config.mode || 'both';
    this.prefix = config.prefix || '';
    this.baseURL = config.baseURL || 'http://localhost:8081';
  }

  /**
   * Register a route that can work with REST, IPC, or both
   */
  registerRoute(definition: RouteDefinition) {
    const { path, method, ipcChannel, streaming, handler } = definition;

    // Register REST endpoint
    if (this.mode === 'rest' || this.mode === 'both') {
      const expressMethod = method.toLowerCase() as 'get' | 'post' | 'put' | 'delete';

      // Ensure the router method exists
      if (!this.router || typeof this.router[expressMethod] !== 'function') {
        throw new Error(`Router method ${expressMethod} is not available. Router: ${this.router}`);
      }

      if (streaming) {
        // Handle streaming endpoints with proper SSE headers
        this.router[expressMethod](path, async (req: Request, res: Response) => {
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
        this.router[expressMethod](path, async (req: Request, res: Response) => {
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

    // Register IPC handler
    if (this.mode === 'ipc' || this.mode === 'both') {
      const channel = ipcChannel || this.pathToIPCChannel(path, method);
      
      if (streaming) {
        // Handle streaming IPC
        ipcMain.handle(channel, async (event, args) => {
          try {
            // Create mock request/response for IPC
            const mockReq = this.createMockRequest(args, path);
            const mockRes = this.createMockResponse(event, true);

            await handler(mockReq, mockRes);
            return { success: true, streaming: true };
          } catch (error) {
            console.error(`IPC ${channel} failed:`, error);
            throw error;
          }
        });
      } else {
        // Handle regular IPC
        ipcMain.handle(channel, async (event, args) => {
          try {
            const mockReq = this.createMockRequest(args, path);
            const mockRes = this.createMockResponse(event, false);
            
            await handler(mockReq, mockRes as any);
            return (mockRes as any).getResult();
          } catch (error) {
            console.error(`IPC ${channel} failed:`, error);
            throw error;
          }
        });
      }

      console.log(`✅ Registered IPC handler: ${channel} -> ${method} ${path}`);
    }
  }

  /**
   * Convert REST path and method to IPC channel name
   */
  private pathToIPCChannel(path: string, method: string): string {
    // Convert /chats -> listChats, GET /chats/:chatId -> getChat, POST /chats -> createChat
    const cleanPath = path
      .replace(/^\//, '') // Remove leading slash
      .replace(/:[^\/]+/g, '') // Remove :params
      .replace(/\//g, '_'); // Replace slashes with underscores

    const resourceName = cleanPath || this.prefix;
    
    if (method === 'GET' && !cleanPath) {
      return `list${this.capitalize(resourceName)}`;
    }
    if (method === 'GET') {
      return `get${this.capitalize(resourceName)}`;
    }
    if (method === 'POST') {
      return `create${this.capitalize(resourceName)}`;
    }
    if (method === 'PUT') {
      return `update${this.capitalize(resourceName)}`;
    }
    if (method === 'DELETE') {
      return `delete${this.capitalize(resourceName)}`;
    }

    return `${method.toLowerCase()}${this.capitalize(resourceName)}`;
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
   * Create common CRUD routes for a resource
   */
  registerCRUDRoutes(resourceName: string, handlers: {
    list?: (req: Request, res: Response) => Promise<any>;
    get?: (req: Request, res: Response) => Promise<any>;
    create?: (req: Request, res: Response) => Promise<any>;
    update?: (req: Request, res: Response) => Promise<any>;
    delete?: (req: Request, res: Response) => Promise<any>;
    listStreaming?: boolean;
  }) {
    const routes: RouteDefinition[] = [];

    if (handlers.list) {
      routes.push({
        path: '/',
        method: 'GET',
        handler: handlers.list,
        streaming: handlers.listStreaming || false,
        ipcChannel: `list${this.capitalize(resourceName)}`
      });
    }

    if (handlers.get) {
      routes.push({
        path: `/:${resourceName}Id`,
        method: 'GET',
        handler: handlers.get,
        ipcChannel: `get${this.capitalize(resourceName)}`
      });
    }

    if (handlers.create) {
      routes.push({
        path: '/',
        method: 'POST',
        handler: handlers.create,
        ipcChannel: `create${this.capitalize(resourceName)}`
      });
    }

    if (handlers.update) {
      routes.push({
        path: `/:${resourceName}Id`,
        method: 'PUT',
        handler: handlers.update,
        ipcChannel: `update${this.capitalize(resourceName)}`
      });
    }

    if (handlers.delete) {
      routes.push({
        path: `/:${resourceName}Id`,
        method: 'DELETE',
        handler: handlers.delete,
        ipcChannel: `delete${this.capitalize(resourceName)}`
      });
    }

    this.registerRoutes(routes);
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
}