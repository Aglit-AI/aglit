import * as dotenv from 'dotenv';
import { BrowserWindow, Menu, Notification, app } from 'electron';
import { ipcMain } from 'electron';
import * as path from 'path';
import 'reflect-metadata';
import { container } from 'tsyringe';
import * as url from 'url';

import { createCommonIPCHandlers } from './adapters/ipc-rest-adapter.js';
import { OllamaInstaller } from './llm/ollama-installer.js';
import { createAgentRouter } from './routers/agent-router.js';
import { createChatRouter } from './routers/chat-router.js';
import { createMCPRouter } from './routers/mcp-router.js';
import { createModelRouter } from './routers/model-router.js';
import { aiRequestQueue } from './services/ai-request-queue.js';
import { ChatService } from './services/chat-service.js';

dotenv.config();

const isDev = process.env.NODE_ENV !== 'production';

let mainWindow: BrowserWindow | null = null;
let mcpRouter: any = null;
let expressApp: any = null;

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    backgroundColor: '#f1f5f9',
    title: 'Enterprise Desktop',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 12, y: 12 } as any,
    resizable: true,
    minimizable: true,
    maximizable: true,
    closable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      plugins: true,
      experimentalFeatures: false,
      webviewTag: true,
      ...(process.env.NODE_ENV === 'development' && {
        webSecurity: false,
        allowRunningInsecureContent: true,
      }),
    },
  });

  // Create application menu
  const template: any = [
    {
      label: 'File',
      submenu: [{ role: 'quit' }],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        {
          label: 'Toggle Developer Tools',
          accelerator: process.platform === 'darwin' ? 'Cmd+D' : 'Ctrl+D',
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.toggleDevTools();
            }
          },
        },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'close' }],
    },
  ];

  if (process.platform === 'darwin') {
    template.unshift({
      label: app.getName(),
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideothers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    });

    // Window menu
    template[4].submenu = [
      { role: 'close' },
      { role: 'minimize' },
      { role: 'zoom' },
      { type: 'separator' },
      { role: 'front' },
    ];
  }

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);

  if (isDev) {
    const devURL = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173';
    await mainWindow.loadURL(devURL);
    mainWindow.webContents.openDevTools({ mode: 'detach' });

    // Enable HMR for development
    mainWindow.webContents.on('did-finish-load', () => {
      console.log('🔄 Window loaded, HMR ready - Testing HMR functionality');
    });
  } else {
    const indexPath = url.pathToFileURL(path.join(__dirname, '../dist/index.html')).toString();
    await mainWindow.loadURL(indexPath);
  }

  // Initialize services
  try {
    console.log('🔧 Initializing services...');

    // Initialize Ollama installer
    const ollamaInstaller = new OllamaInstaller();
    console.log('✅ Ollama installer initialized');

    // Start MCP Service immediately (don't wait for Express server)
    try {
      console.log('🚀 Starting MCP Service immediately...');

      // Create and mount the MCP router with configuration
      mcpRouter = createMCPRouter({
        google: {
          clientId: process.env.GOOGLE_CLIENT_ID || '',
          clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
          redirectUri:
            process.env.GOOGLE_REDIRECT_URI || 'http://localhost:8080/mcp/auth/google/callback',
        },
        microsoft: {
          clientId: process.env.MICROSOFT_CLIENT_ID || '',
          clientSecret: process.env.MICROSOFT_CLIENT_SECRET || '',
          redirectUri:
            process.env.MICROSOFT_REDIRECT_URI ||
            'http://localhost:8080/mcp/auth/microsoft/callback',
          tenantId: process.env.MICROSOFT_TENANT_ID || 'common',
        },
      });

      // Start the MCP server immediately
      await mcpRouter.startMCPServer();
      console.log('✅ MCP Server started successfully');

      // Create chat service (needed by agent router)
      const chatService = new ChatService();

      // Create and mount the agent router
      const agentRouter = createAgentRouter({
        oauthManager: mcpRouter.getOAuthManager(),
        toolRegistry: mcpRouter.getToolRegistry(),
        chatService,
      }) as any; // Type as any to access the exposed methods

      // Now start the Express server
      console.log('🚀 Starting Express Server...');

      // Create Express app
      const express = require('express');
      const cors = require('cors');
      const helmet = require('helmet');

      expressApp = express();

      // Setup middleware
      expressApp.use(
        helmet({
          contentSecurityPolicy: false, // We need to disable this for OAuth redirects
        })
      );
      expressApp.use(
        cors({
          origin: ['http://localhost:5173', 'http://localhost:3000'],
          credentials: true,
        })
      );
      expressApp.use(express.json());
      expressApp.use(express.urlencoded({ extended: true }));

      // chatService already created above

      // Create and mount the chat router
      const chatRouter = createChatRouter({
        chatService,
      });

      // Create and mount the model router
      const modelRouter = createModelRouter({
        ollamaInstaller,
      });

      // Add health check endpoint
      expressApp.get('/health', (req: any, res: any) => {
        res.json({
          status: 'ok',
          timestamp: new Date().toISOString(),
          mcpServer: 'running',
          services: ['mcp', 'agents', 'models', 'chat'],
        });
      });

      // Add AI queue status endpoint for debugging
      expressApp.get('/debug/queue', (req: any, res: any) => {
        const status = aiRequestQueue.getQueueStatus();
        res.json({
          status: 'ok',
          queue: status,
          timestamp: new Date().toISOString(),
        });
      });

      // Add endpoint to clear the queue (emergency use)
      expressApp.post('/debug/queue/clear', (req: any, res: any) => {
        const cleared = aiRequestQueue.clearQueue();
        res.json({
          status: 'ok',
          cleared,
          message: `Cleared ${cleared} requests from queue`,
          timestamp: new Date().toISOString(),
        });
      });

      // Mount routers
      expressApp.use('/mcp', mcpRouter);
      expressApp.use('/agents', agentRouter);
      expressApp.use('/chats', chatRouter);
      expressApp.use('/models', modelRouter);

      // Start the Express server
      const port = parseInt(process.env.SERVER_PORT || '8080');
      const host = process.env.SERVER_HOST || 'localhost';

      expressApp.listen(port, host, async () => {
        console.log(`🚀 Express Server running on http://${host}:${port}`);
        console.log(`📊 Health check: http://${host}:${port}/health`);
        console.log(`🔧 MCP endpoints: http://${host}:${port}/mcp/*`);
        console.log(`🤖 Agent endpoints: http://${host}:${port}/agents/*`);
        console.log(`💬 Chat endpoints: http://${host}:${port}/chats/*`);
        console.log(`🧠 Model endpoints: http://${host}:${port}/models/*`);

        // Create IPC handlers AFTER the server is listening
        console.log('🔧 Setting up IPC-to-REST adapter...');
        const ipcAdapter = createCommonIPCHandlers(expressApp, `http://${host}:${port}`);
        console.log('✅ IPC-to-REST adapter created successfully');

        // Add a simple test IPC handler to verify basic functionality
        ipcMain.handle('testIPC', async (event, args) => {
          return { success: true, message: 'IPC is working!', args };
        });

        // Add notification handler
        ipcMain.handle('showNotification', async (event, args) => {
          try {
            const { title, body, silent = false } = args;

            // Check if notifications are supported
            if (Notification.isSupported()) {
              const notification = new Notification({
                title: title || 'Enterprise Desktop',
                body: body || 'Message completed',
                silent: silent,
                timeoutType: 'default',
              });

              notification.show();

              // Focus the window when notification is clicked
              notification.on('click', () => {
                if (mainWindow) {
                  if (mainWindow.isMinimized()) mainWindow.restore();
                  mainWindow.focus();
                }
              });

              return { success: true, message: 'Notification shown' };
            } else {
              return { success: false, message: 'Notifications not supported' };
            }
          } catch (error) {
            console.error('Failed to show notification:', error);
            return {
              success: false,
              error: error instanceof Error ? error.message : 'Unknown error',
            };
          }
        });

        // Initialize the Executive Assistant agent with default tools via the agent management service
        try {
          const executiveAgentId = 'executive-assistant-default';
          const defaultTools = [
            'google_calendar_list',
            'google_drive_list',
            'google_gmail_list',
            'google_gmail_send',
            'google_find_contact',
          ];

          // Use the agent management service to properly initialize the agent
          await agentRouter.initializeDefaultAgent(executiveAgentId, defaultTools);
          console.log(
            '✅ Executive Assistant agent initialized with default tools via agent service'
          );
        } catch (error) {
          console.warn('⚠️ Failed to initialize Executive Assistant agent:', error);
        }

        console.log('🎉 MCP Server and Express Server are now ready!');
      });

      console.log('✅ MCP Service and Express Server started successfully');

      console.log('Available integrations:');

      // Log available providers
      if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
        console.log('  ✅ Google Workspace');
      } else {
        console.log('  ⚠️  Google Workspace (not configured)');
      }

      if (process.env.MICROSOFT_CLIENT_ID && process.env.MICROSOFT_CLIENT_SECRET) {
        console.log('  ✅ Microsoft 365');
      } else {
        console.log('  ⚠️  Microsoft 365 (not configured)');
      }

      console.log('✅ All services initialized successfully');
    } catch (err) {
      console.error('⚠️ Failed to start MCP Service and Express Server:', err);
    }
  } catch (error) {
    console.error('❌ Failed to initialize services:', error);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

app.on('before-quit', async () => {
  try {
    if (mcpRouter) {
      await mcpRouter.stopMCPServer();
      mcpRouter = null;
    }
    if (expressApp) {
      // Close the Express server
      expressApp.close();
      expressApp = null;
    }
  } catch (error) {
    // Ignore cleanup errors on exit
    console.warn('Cleanup error:', error);
  }
});
