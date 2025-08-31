import { ipcMain } from 'electron';
import { Router } from 'express';

/**
 * IPC-to-REST adapter that automatically creates IPC handlers from Express routes
 * This allows you to define REST endpoints and automatically expose them as IPC handlers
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
  createIPCHandler(ipcChannel: string, restMethod: string, restPath: string) {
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

  /**
   * Create multiple IPC handlers from a route mapping
   */
  createHandlers(routeMap: Array<{ ipc: string; method: string; path: string }>) {
    routeMap.forEach(({ ipc, method, path }) => {
      this.createIPCHandler(ipc, method, path);
    });
  }
}

/**
 * Helper function to create IPC handlers for common REST operations
 */
export function createCommonIPCHandlers(router: Router, baseURL: string = 'http://localhost:8080') {
  const adapter = new IPCRestAdapter(router, baseURL);
  
  // Define common IPC-to-REST mappings
  const commonRoutes = [
    { ipc: 'sendChatMessage', method: 'POST', path: '/chat/send' },
    { ipc: 'getChatModels', method: 'GET', path: '/chat/models' },
    { ipc: 'getChatHealth', method: 'GET', path: '/chat/health' },
    { ipc: 'getAgentTools', method: 'GET', path: '/agents/tools' },
    { ipc: 'executeTool', method: 'POST', path: '/agents/tools/execute' },
  ];

  adapter.createHandlers(commonRoutes);
  return adapter;
}
