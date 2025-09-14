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
  createIPCHandler(
    ipcChannel: string,
    restMethod: string,
    restPath: string,
    options: { streaming?: boolean } = {}
  ) {
    if (options.streaming) {
      // Handle streaming responses using Node.js http module for better streaming support
      ipcMain.handle(ipcChannel, async (event, args) => {
        try {
          // Handle URL parameters (e.g., :agentId)
          let url = `${this.baseURL}${restPath}`;
          if (args.agentId && restPath.includes(':agentId')) {
            url = url.replace(':agentId', args.agentId);
          }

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
              Accept: 'text/event-stream',
              'x-streaming': 'true',
            },
          };

          return new Promise((resolve, reject) => {
            const req = http.request(options, (res: any) => {
              if (res.statusCode !== 200) {
                reject(new Error(`HTTP error! status: ${res.statusCode}`));
                return;
              }

              let buffer = '';

              res.on('data', (chunk: Buffer) => {
                const chunkStr = chunk.toString();
                buffer += chunkStr;

                // Process Server-Sent Events
                const lines = buffer.split('\n');
                buffer = lines.pop() || ''; // Keep incomplete line in buffer

                for (const line of lines) {
                  if (line.startsWith('data: ')) {
                    try {
                      const data = JSON.parse(line.slice(6));
                      event.sender.send('chat-stream', data);
                    } catch (e) {
                      console.warn('Failed to parse SSE data:', line, e);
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
                        console.warn('Failed to parse remaining SSE data:', line, e);
                      }
                    }
                  }
                }

                resolve({ success: true, streaming: true });
              });
            });

            req.on('error', (error: Error) => {
              console.error(`🔧 HTTP request error:`, error);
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
          // Handle URL parameters (e.g., :agentId, :userId, :chatId, :messageIndex)
          let url = `${this.baseURL}${restPath}`;

          // Replace all URL parameters
          if (args.agentId && restPath.includes(':agentId')) {
            url = url.replace(':agentId', args.agentId);
          }
          if (args.userId && restPath.includes(':userId')) {
            url = url.replace(':userId', args.userId);
          }
          if (args.chatId && restPath.includes(':chatId')) {
            url = url.replace(':chatId', args.chatId);
          }
          if (args.messageIndex !== undefined && restPath.includes(':messageIndex')) {
            url = url.replace(':messageIndex', args.messageIndex.toString());
          }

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
  }

  /**
   * Create multiple IPC handlers from a route mapping
   */
  createHandlers(
    routeMap: Array<{ ipc: string; method: string; path: string; streaming?: boolean }>
  ) {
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
    { ipc: 'sendChatMessage', method: 'POST', path: '/agents/:agentId/send', streaming: true },
    { ipc: 'getChatModels', method: 'GET', path: '/chat/models' },
    { ipc: 'getChatHealth', method: 'GET', path: '/chat/health' },
    // Fixed routes - removed duplicate /agents/agents/
    { ipc: 'getUserTools', method: 'GET', path: '/user/tools' },
    { ipc: 'executeAgentTool', method: 'POST', path: '/agents/:agentId/tools/execute' },
    { ipc: 'cancelChatStream', method: 'POST', path: '/agents/:agentId/cancel-stream' },
    // Chat persistence endpoints
    { ipc: 'listChats', method: 'GET', path: '/chats', streaming: true },
    { ipc: 'getChat', method: 'GET', path: '/chats/:chatId' },
    { ipc: 'createChat', method: 'POST', path: '/chats' },
    { ipc: 'updateChat', method: 'PUT', path: '/chats/:chatId' },
    { ipc: 'addMessage', method: 'POST', path: '/chats/:chatId/messages' },
    { ipc: 'updateMessage', method: 'PUT', path: '/chats/:chatId/messages/:messageIndex' },
    { ipc: 'deleteChat', method: 'DELETE', path: '/chats/:chatId' },
    { ipc: 'clearChats', method: 'DELETE', path: '/chats' },
    // Agent management
    { ipc: 'deleteAgent', method: 'DELETE', path: '/agents/:agentId' },
    // Model management endpoints
    { ipc: 'getModels', method: 'GET', path: '/models' },
    { ipc: 'pullModel', method: 'POST', path: '/models/pull' },
    { ipc: 'removeModel', method: 'DELETE', path: '/models/:modelName' },
    { ipc: 'getOllamaStatus', method: 'GET', path: '/models/ollama/status' },
    { ipc: 'installOllama', method: 'POST', path: '/models/ollama/install' },
    { ipc: 'startOllama', method: 'POST', path: '/models/ollama/start' },
    { ipc: 'stopOllama', method: 'POST', path: '/models/ollama/stop' },
  ];

  adapter.createHandlers(commonRoutes);
  return adapter;
}
