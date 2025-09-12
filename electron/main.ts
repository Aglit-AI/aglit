import * as dotenv from 'dotenv';
// Conditional Electron imports - only when running in Electron context
let BrowserWindow: any, Menu: any, Notification: any, app: any, ipcMain: any;

try {
  // Only import Electron if we're in an Electron context
  const electron = require('electron');
  BrowserWindow = electron.BrowserWindow;
  Menu = electron.Menu;
  Notification = electron.Notification;
  app = electron.app;
  ipcMain = electron.ipcMain;
} catch (error) {
  // Running as pure Node.js (Claude Desktop scenario)
  console.log('🔧 Running as pure Node.js MCP server (no Electron context)');
}
import * as path from 'path';
import 'reflect-metadata';
import { container } from 'tsyringe';
import * as url from 'url';

// import { createCommonIPCHandlers } from './adapters/ipc-rest-adapter.js'; // Now using BaseRouter system
import { OllamaInstaller } from './llm/ollama-installer.js';
import { createAgentRouter } from './routers/agent-router.js';
import { createChatRouter } from './routers/chat-router.js';
import { createMCPRouter } from './routers/mcp-router.js';
import { createModelRouter } from './routers/model-router.js';
import { createProxyRouter } from './routers/proxy-router.js';
import { createUserRouter } from './routers/user-router.js';
import { ChatService } from './services/chat-service.js';
import { ProxyService } from './services/proxy-service.js';

dotenv.config();

const isDev = process.env.NODE_ENV !== 'production';

// Detect if we're running as MCP server for Claude Desktop
// When Claude Desktop runs this, it expects stdio MCP only, no Express server
const isElectronContext = !!app; // Electron app object is available
const isMCPOnly = process.argv.includes('--mcp-only') || 
                  process.env.MCP_MODE === 'true' ||
                  !isElectronContext; // Running as pure Node.js (Claude Desktop scenario)

// Debug logging for mode detection
console.log('🔍 [DEBUG] Mode detection:', {
  isDev,
  isMCPOnly,
  isElectronContext,
  'process.argv': process.argv,
  'NODE_ENV': process.env.NODE_ENV,
  'MCP_MODE': process.env.MCP_MODE,
  'stdout.isTTY': process.stdout.isTTY,
});

// Global EPIPE protection for console methods
function protectConsoleFromEPIPE() {
  const originalLog = console.log;
  const originalError = console.error;
  const originalWarn = console.warn;
  const originalInfo = console.info;

  console.log = (...args) => {
    try {
      originalLog.apply(console, args);
    } catch (error) {
      // Silently ignore EPIPE errors to prevent crashes
      if ((error as any).code !== 'EPIPE') {
        // Re-throw non-EPIPE errors
        throw error;
      }
    }
  };

  console.error = (...args) => {
    try {
      originalError.apply(console, args);
    } catch (error) {
      if ((error as any).code !== 'EPIPE') {
        throw error;
      }
    }
  };

  console.warn = (...args) => {
    try {
      originalWarn.apply(console, args);
    } catch (error) {
      if ((error as any).code !== 'EPIPE') {
        throw error;
      }
    }
  };

  console.info = (...args) => {
    try {
      originalInfo.apply(console, args);
    } catch (error) {
      if ((error as any).code !== 'EPIPE') {
        throw error;
      }
    }
  };
}

// Apply EPIPE protection immediately
protectConsoleFromEPIPE();

let mainWindow: any = null; // BrowserWindow type only available in Electron context
let mcpRouter: any = null;
let expressApp: any = null;

async function initializeServices() {
  // Initialize services
  try {
    console.log('🔧 Initializing services...');

    // Initialize Ollama installer
    const ollamaInstaller = new OllamaInstaller();
    console.log('✅ Ollama installer initialized');

    // Start MCP Service immediately (don't wait for Express server)
    try {
      console.log('🚀 Starting MCP Service immediately...');

      // Create chat service (needed by MCP router for context optimization)
      const chatService = new ChatService();

      // Create and mount the MCP router with configuration (always enable tool execution)
      mcpRouter = createMCPRouter({
        google: {
          clientId: process.env.GOOGLE_CLIENT_ID || '',
          clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
          redirectUri:
            process.env.GOOGLE_REDIRECT_URI || 'http://localhost:8081/mcp/auth/google/callback',
        },
        chatService,
        enableToolExecution: true, // Always enable tool execution
      });

      // Start the MCP server immediately with stdio transport
      await mcpRouter.startMCPServer();
      console.log('✅ MCP Server started successfully');

      // If running in MCP-only mode (Claude Desktop), skip Express server
      if (isMCPOnly) {
        console.log('🔧 Running in MCP-only mode for Claude Desktop');
        console.log('✅ MCP Service and Express Server started successfully');
        console.log('Available integrations:');
        console.log('  ✅ Google Workspace');
        console.log('✅ All services initialized successfully');
        return; // Exit early, don't start Express server or Electron UI
      }

      // chatService already created above

      // Create routers
      const agentRouter = createAgentRouter({
        oauthManager: mcpRouter.getOAuthManager(),
        toolRegistry: mcpRouter.getToolRegistry(),
        chatService,
      }) as any; // Type as any to access the exposed methods

      const userRouter = createUserRouter({
        oauthManager: mcpRouter.getOAuthManager(),
        toolRegistry: mcpRouter.getToolRegistry(),
      });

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
          contentSecurityPolicy: {
            directives: {
              defaultSrc: ["'self'"],
              scriptSrc: ["'self'", "'unsafe-inline'"], // Removed 'unsafe-eval' for security
              styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
              fontSrc: ["'self'", "https://fonts.gstatic.com"],
              imgSrc: ["'self'", "data:", "https:"],
              connectSrc: ["'self'", "http://localhost:*", "https://api.anthropic.com", "https://*.googleapis.com", "https://accounts.google.com"],
              frameSrc: ["'self'", "http://localhost:*", "https://drive.google.com", "https://*.googleapis.com", "https://accounts.google.com"],
            },
          },
          frameguard: false, // Disable X-Frame-Options to allow our proxy content to be embedded in iframes
        })
      );
      expressApp.use(
        cors({
          origin: ['http://localhost:5173', 'http://localhost:3000'],
          credentials: true,
        })
      );
      expressApp.use(express.json({ limit: '50mb' }));
      expressApp.use(express.urlencoded({ extended: true, limit: '50mb' }));

      // chatService already created above

      // Create and mount the chat router
      const chatRouter = createChatRouter({
        chatService,
        agentChatService: (agentRouter as any).agentChatService,
      });

      // Create and mount the model router
      const modelRouter = createModelRouter({
        ollamaInstaller,
      });

      // Create and mount the proxy router
      const proxyService = container.resolve(ProxyService);
      const proxyRouter = createProxyRouter({
        proxyService,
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


      // Mount routers
      // IMPORTANT: Mount parameterized routes BEFORE static routes for proper matching
      
      // Mount MCP router with new URL structure: /agent-id/mcp/* (FIRST!)
      // Simple parameterized route - will match any path segment that isn't handled by static routes below
      expressApp.use('/:agentId/mcp', (req: any, res: any, next: any) => {
        // Skip if agentId matches reserved static route names
        const agentId = req.params.agentId;
        const reservedNames = ['mcp', 'agents', 'users', 'chats', 'models', 'proxy', 'health'];
        
        if (reservedNames.includes(agentId)) {
          return next('route'); // Skip this handler and try the next route
        }
        
        console.log(`🔍 [MCP Route] Matched agent route with agentId: ${agentId}`);
        next();
      }, mcpRouter);
      
      // Mount static routes AFTER parameterized routes
      expressApp.use('/mcp', mcpRouter);
      expressApp.use('/agents', agentRouter);
      expressApp.use('/user', userRouter);
      expressApp.use('/chats', chatRouter);
      expressApp.use('/models', modelRouter);
      expressApp.use('/proxy', proxyRouter);

      // Start the Express server
      const port = parseInt(process.env.SERVER_PORT || '8081');
      const host = process.env.SERVER_HOST || 'localhost';

      await new Promise<void>((resolve, reject) => {
        const server = expressApp.listen(port, host, () => {
          console.log(`🚀 Express Server running on http://${host}:${port}`);
          console.log(`📊 Health check: http://${host}:${port}/health`);
          console.log(`🔧 MCP endpoints: http://${host}:${port}/mcp/*`);
          console.log(`🤖 Agent endpoints: http://${host}:${port}/agents/*`);
          console.log(`👤 User endpoints: http://${host}:${port}/users/*`);
          console.log(`💬 Chat endpoints: http://${host}:${port}/chats/*`);
          console.log(`🧠 Model endpoints: http://${host}:${port}/models/*`);
          console.log(`🌐 Proxy endpoints: http://${host}:${port}/proxy/*`);

          // Create IPC handlers AFTER the server is listening
          console.log('🔧 IPC handlers now provided by BaseRouter system');
          // const ipcAdapter = createCommonIPCHandlers(expressApp, `http://${host}:${port}`); // Now using BaseRouter system
          console.log('✅ IPC handlers available via BaseRouter');

          // Add a simple test IPC handler to verify basic functionality
          ipcMain.handle('testIPC', async (event: any, args: any) => {
            return { success: true, message: 'IPC is working!', args };
          });

          // Add notification handler
          ipcMain.handle('showNotification', async (event: any, args: any) => {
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

          // Add openExternal handler for opening URLs in browser
          ipcMain.handle('openExternal', async (event: any, url: any) => {
            try {
              console.log('📖 Main process: openExternal called with URL:', url);
              const { shell } = require('electron');
              await shell.openExternal(url);
              console.log('📖 Main process: Successfully opened URL in external browser');
              return { success: true, message: 'URL opened in external browser' };
            } catch (error) {
              console.error('📖 Main process: Failed to open external URL:', error);
              return {
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error',
              };
            }
          });

          // Default agents are now initialized automatically in agent-router.ts via DEFAULT_AGENTS config
          console.log(
            '✅ Executive Assistant agent initialized with default tools via agent service'
          );

          console.log('🎉 MCP Server and Express Server are now ready!');
          resolve();
        });

        server.on('error', (error: Error) => {
          console.error('❌ Failed to start Express server:', error);
          reject(error);
        });
      });

      console.log('✅ MCP Service and Express Server started successfully');

      console.log('Available integrations:');

      // Log available providers
      if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
        console.log('  ✅ Google Workspace');
      } else {
        console.log('  ⚠️  Google Workspace (not configured)');
      }

      console.log('✅ All services initialized successfully');
    } catch (err) {
      console.error('⚠️ Failed to start MCP Service and Express Server:', err);
      throw err;
    }
  } catch (error) {
    console.error('❌ Failed to initialize services:', error);
    throw error;
  }
}

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    backgroundColor: '#f1f5f9',
    title: 'Enterprise Desktop',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 4, y: 4 } as any,
    resizable: true,
    minimizable: true,
    maximizable: true,
    closable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false, // Keep disabled for security
      webSecurity: true, // Keep enabled for security
      allowRunningInsecureContent: false, // Keep disabled for security
      plugins: false, // Disable plugins for security
      experimentalFeatures: false,
      webviewTag: false, // Disable unless specifically needed
      // Add proper Content Security Policy
      additionalArguments: [
        '--enable-features=ElectronSerialChooser,ElectronWebUSB'
      ],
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
    
    // Wait for frontend server to be available
    const waitForFrontend = async (url: string, maxRetries = 30, retryDelay = 1000) => {
      for (let i = 0; i < maxRetries; i++) {
        try {
          await mainWindow!.loadURL(url);
          console.log('✅ Frontend server connected successfully');
          return;
        } catch (error) {
          if (i < maxRetries - 1) {
            console.log(`⏳ Waiting for frontend server... (${i + 1}/${maxRetries})`);
            await new Promise(resolve => setTimeout(resolve, retryDelay));
          } else {
            console.error('❌ Failed to connect to frontend server after maximum retries');
            throw error;
          }
        }
      }
    };

    await waitForFrontend(devURL);
    mainWindow.webContents.openDevTools({ mode: 'detach' });

    // Enable HMR for development
    mainWindow.webContents.on('did-finish-load', () => {
      console.log('🔄 Window loaded, HMR ready - Testing HMR functionality');
    });
  } else {
    const indexPath = url.pathToFileURL(path.join(__dirname, '../dist/index.html')).toString();
    await mainWindow.loadURL(indexPath);
  }

  // Services are now initialized before window creation

  // Handle traffic light visibility
  let trafficLightVisible = false;
  
  const showTrafficLights = () => {
    if (mainWindow && !trafficLightVisible) {
      (mainWindow as any).setTrafficLightPosition({ x: 4, y: 4 });
      trafficLightVisible = true;
    }
  };
  
  const hideTrafficLights = () => {
    if (mainWindow && trafficLightVisible) {
      // Move off-screen to hide
      (mainWindow as any).setTrafficLightPosition({ x: -100, y: 4 });
      trafficLightVisible = false;
    }
  };
  
  // Initially hide traffic lights
  setTimeout(hideTrafficLights, 100);
  
  // Show/hide based on mouse position
  ipcMain.on('traffic-lights-hover', (event: any, isHovering: any) => {
    if (isHovering) {
      showTrafficLights();
    } else {
      // Delay hiding to prevent flicker
      setTimeout(() => {
        if (!trafficLightVisible) return;
        hideTrafficLights();
      }, 500);
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Startup logic - different for Electron vs Pure Node.js
if (isElectronContext) {
  // Electron application startup
  app.whenReady().then(async () => {
    try {
      await initializeServices();
      
      // Only create Electron window if not running in MCP-only mode
      if (!isMCPOnly) {
        await createWindow();
      } else {
        // In MCP-only mode, just keep the process running for Claude Desktop
        console.log('🔧 Running in MCP-only mode - no Electron window created');
      }
    } catch (error) {
      console.error('❌ Failed to initialize application:', error);
      if (!isMCPOnly) {
        app.quit();
      } else {
        // In MCP mode, exit with error code for Claude Desktop
        process.exit(1);
      }
    }
  });
} else {
  // Pure Node.js startup for Claude Desktop
  console.log('🚀 Starting MCP Server in Node.js mode...');
  
  initializeServices()
    .then(() => {
      console.log('✅ MCP Server started successfully in Node.js mode');
      // Keep process running for Claude Desktop stdio communication
    })
    .catch((error) => {
      console.error('❌ Failed to initialize MCP server:', error);
      process.exit(1);
    });
}

// Electron-specific event handlers (only when running in Electron context)
if (isElectronContext) {
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('activate', () => {
    if (!isMCPOnly && BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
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

} // End of isElectronContext conditional block
