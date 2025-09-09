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
      
      if (streaming) {
        // Handle streaming endpoints
        this.router[expressMethod](path, async (req: Request, res: Response) => {
          try {
            // Set up SSE headers for streaming
            res.writeHead(200, {
              'Content-Type': 'text/event-stream',
              'Cache-Control': 'no-cache',
              'Connection': 'keep-alive',
              'Access-Control-Allow-Origin': '*',
              'Access-Control-Allow-Headers': 'Cache-Control'
            });

            await handler(req, res);
          } catch (error) {
            console.error(`Stream ${path} error:`, error);
            if (!res.headersSent) {
              res.status(500).json({ error: 'Failed to stream data' });
            }
          }
        });
      } else {
        // Handle regular REST endpoints
        this.router[expressMethod](path, async (req: Request, res: Response) => {
          try {
            const result = await handler(req);
            res.json(result);
          } catch (error) {
            console.error(`${method} ${path} error:`, error);
            res.status(500).json({ error: 'Internal server error' });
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
            // Create a mock request object for compatibility
            const mockReq = {
              body: args,
              params: args,
              query: args,
            };

            // Create a mock response object that sends data via IPC
            const mockRes = {
              write: (data: string) => {
                // Parse SSE data format and send as IPC event
                if (data.startsWith('data: ')) {
                  try {
                    const jsonData = JSON.parse(data.slice(6));
                    event.sender.send('stream-data', { channel, data: jsonData });
                  } catch (e) {
                    console.warn('Failed to parse SSE data:', data, e);
                  }
                }
              },
              writeHead: () => {}, // No-op for IPC
            };

            await handler(mockReq, mockRes as any);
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
            const mockReq = {
              body: args,
              params: args,
              query: args,
            };
            
            const result = await handler(mockReq);
            return result;
          } catch (error) {
            console.error(`IPC ${channel} failed:`, error);
            throw error;
          }
        });
      }
    }
  }

  /**
   * Convert REST path and method to IPC channel name
   */
  private pathToIPCChannel(path: string, method: string): string {
    // Convert /chats/:userId to getChatsForUser, /models to getModels, etc.
    const cleanPath = path
      .replace(/^\//, '') // Remove leading slash
      .replace(/:[^\/]+/g, '') // Remove :params
      .replace(/\//g, '_'); // Replace slashes with underscores

    const methodPrefix = method.toLowerCase() === 'get' ? 'get' : method.toLowerCase();
    return `${methodPrefix}${this.toCamelCase(cleanPath || 'data')}`;
  }

  private toCamelCase(str: string): string {
    return str.replace(/_(.)/g, (_, letter) => letter.toUpperCase())
              .replace(/^(.)/, (_, letter) => letter.toUpperCase());
  }

  /**
   * Get the Express router instance
   */
  getRouter(): Router {
    return this.router;
  }

  /**
   * Register multiple routes at once
   */
  registerRoutes(definitions: RouteDefinition[]) {
    definitions.forEach(def => this.registerRoute(def));
  }
}