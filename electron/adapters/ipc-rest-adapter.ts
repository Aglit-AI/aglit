import { ipcMain } from 'electron';
import { Router } from 'express';

/**
 * IPC-to-REST adapter that automatically creates IPC handlers from Express routes
 * This allows you to define REST endpoints and automatically expose them as IPC handlers
 * with support for both regular responses and streaming responses
 */
export class IPCRestAdapter {
  private router: Router;
  private baseURL: string;

  constructor(router: Router, baseURL: string = 'http://localhost:8080') {
    this.router = router;
    this.baseURL = baseURL;
  }

  /**
   * Create an IPC handler that calls a REST endpoint
   */
  createIPCHandler(ipcChannel: string, restMethod: string, restPath: string, options: { streaming?: boolean } = {}) {
    console.log(`🔧 Registering IPC handler: ${ipcChannel} -> ${restMethod} ${restPath}${options.streaming ? ' (streaming)' : ''}`);
    
    if (options.streaming) {
      // Handle streaming responses using Node.js http module for better streaming support
      ipcMain.handle(ipcChannel, async (event, args) => {
        try {
          const url = `${this.baseURL}${restPath}`;
          console.log(`🔧 IPC ${ipcChannel} -> ${restMethod} ${url} (streaming)`);

          // Use Node.js http module for streaming support
          const http = require('http');
          const urlObj = new URL(url);
          
          const postData = restMethod !== 'GET' ? JSON.stringify(args) : '';
          
          const options = {
            hostname: urlObj.hostname,
            port: urlObj.port,
            path: urlObj.pathname + urlObj.search,
            method: restMethod.toUpperCase(),
            headers: {
              'Content-Type': 'application/json',
              'Accept': 'text/event-stream',
              'x-streaming': 'true'
            }
          };

          return new Promise((resolve, reject) => {
            const req = http.request(options, (res: any) => {
              if (res.statusCode !== 200) {
                reject(new Error(`HTTP error! status: ${res.statusCode}`));
                return;
              }

              let buffer = '';
              
              res.on('data', (chunk: Buffer) => {
                buffer += chunk.toString();
                
                // Process Server-Sent Events
                const lines = buffer.split('\n');
                buffer = lines.pop() || ''; // Keep incomplete line in buffer
                
                for (const line of lines) {
                  if (line.startsWith('data: ')) {
                    try {
                      const data = JSON.parse(line.slice(6));
                      event.sender.send('chat-stream', data);
                    } catch (e) {
                      console.warn('Failed to parse SSE data:', line);
                    }
                  }
                }
              });

              res.on('end', () => {
                // Process any remaining data
                if (buffer.trim()) {
                  const lines = buffer.split('\n');
                  for (const line of lines) {
                    if (line.startsWith('data: ')) {
                      try {
                        const data = JSON.parse(line.slice(6));
                        event.sender.send('chat-stream', data);
                      } catch (e) {
                        console.warn('Failed to parse SSE data:', line);
                      }
                    }
                  }
                }
                
                resolve({ success: true, streaming: true });
              });
            });

            req.on('error', (error: Error) => {
              reject(error);
            });

            if (postData) {
              req.write(postData);
            }
            
            req.end();
          });
        } catch (error) {
          console.error(`IPC ${ipcChannel} failed:`, error);
          throw error;
        }
      });
    } else {
      // Handle regular REST responses
      ipcMain.handle(ipcChannel, async (event, args) => {
        try {
          const url = `${this.baseURL}${restPath}`;
          console.log(`🔧 IPC ${ipcChannel} -> ${restMethod} ${url}`);

          const response = await fetch(url, {
            method: restMethod.toUpperCase(),
            headers: {
              'Content-Type': 'application/json',
            },
            body: restMethod !== 'GET' ? JSON.stringify(args) : undefined,
          });

          if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
          }

          const result = await response.json();
          return result;
        } catch (error) {
          console.error(`IPC ${ipcChannel} failed:`, error);
          throw error;
        }
      });
    }
    
    console.log(`✅ IPC handler registered: ${ipcChannel}`);
  }

  /**
   * Create multiple IPC handlers from a route mapping
   */
  createHandlers(routeMap: Array<{ ipc: string; method: string; path: string; streaming?: boolean }>) {
    routeMap.forEach(({ ipc, method, path, streaming }) => {
      this.createIPCHandler(ipc, method, path, { streaming });
    });
  }
}

/**
 * Helper function to create IPC handlers for common REST operations
 */
export function createCommonIPCHandlers(router: Router, baseURL: string = 'http://localhost:8080') {
  const adapter = new IPCRestAdapter(router, baseURL);
  
  // Define common IPC-to-REST mappings. Useful for when we want to expose
  // the same routes on a website or for enterprise use cases.
  const commonRoutes = [
    { ipc: 'sendChatMessage', method: 'POST', path: '/chat/send', streaming: true },
    { ipc: 'getChatModels', method: 'GET', path: '/chat/models' },
    { ipc: 'getChatHealth', method: 'GET', path: '/chat/health' },
    { ipc: 'getAgentTools', method: 'GET', path: '/agents/tools' },
    { ipc: 'executeTool', method: 'POST', path: '/agents/tools/execute' },
  ];

  adapter.createHandlers(commonRoutes);
  return adapter;
}
