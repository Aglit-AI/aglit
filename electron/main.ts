import { app, BrowserWindow } from 'electron'
import * as path from 'path'
import * as url from 'url'
import * as dotenv from 'dotenv'
import 'reflect-metadata'
import { container } from 'tsyringe'
import { createMCPRouter } from './routers/mcp-router.js'
import { createAgentRouter } from './routers/agent-router.js'

import { createModelRouter } from './routers/model-router.js'
import { createChatRouter } from './routers/chat-router.js'
import { OllamaInstaller } from './llm/ollama-installer.js'
import { createCommonIPCHandlers } from './adapters/ipc-rest-adapter.js'
import { ipcMain } from 'electron'

dotenv.config()

const isDev = process.env.NODE_ENV !== 'production'

let mainWindow: BrowserWindow | null = null
let mcpRouter: any = null
let expressApp: any = null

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
      })
    },
  })

  if (isDev) {
    const devURL = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173'
    await mainWindow.loadURL(devURL)
    mainWindow.webContents.openDevTools({ mode: 'detach' })
  } else {
    const indexPath = url.pathToFileURL(path.join(__dirname, '../dist/index.html')).toString()
    await mainWindow.loadURL(indexPath)
  }

  // Initialize services
  try {
    console.log('🔧 Initializing services...')
    
    // Initialize Ollama installer
    const ollamaInstaller = new OllamaInstaller()
    console.log('✅ Ollama installer initialized')

    // Start MCP Service and Express server directly in main process
    try {
      console.log('🚀 Starting MCP Service and Express Server...')
      
      // Create Express app
      const express = require('express');
      const cors = require('cors');
      const helmet = require('helmet');
      
      expressApp = express();
      
      // Setup middleware
      expressApp.use(helmet({
        contentSecurityPolicy: false // We need to disable this for OAuth redirects
      }));
      expressApp.use(cors({
        origin: ['http://localhost:5173', 'http://localhost:3000'],
        credentials: true
      }));
      expressApp.use(express.json());
      expressApp.use(express.urlencoded({ extended: true }));

      // Create and mount the MCP router with configuration
      mcpRouter = createMCPRouter({
        google: {
          clientId: process.env.GOOGLE_CLIENT_ID || '',
          clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
          redirectUri: process.env.GOOGLE_REDIRECT_URI || 'http://localhost:8080/mcp/auth/google/callback'
        },
        microsoft: {
          clientId: process.env.MICROSOFT_CLIENT_ID || '',
          clientSecret: process.env.MICROSOFT_CLIENT_SECRET || '',
          redirectUri: process.env.MICROSOFT_REDIRECT_URI || 'http://localhost:8080/mcp/auth/microsoft/callback',
          tenantId: process.env.MICROSOFT_TENANT_ID || 'common'
        }
      });

      // Create and mount the agent router
      const agentRouter = createAgentRouter({
        oauthManager: mcpRouter.getOAuthManager(),
        toolRegistry: mcpRouter.getToolRegistry()
      });



      // Create and mount the model router
      const modelRouter = createModelRouter({
        ollamaInstaller
      });

      // Create and mount the chat router
      const chatRouter = createChatRouter({});

      // Mount routers
      expressApp.use('/mcp', mcpRouter);
      expressApp.use('/agents', agentRouter);

      expressApp.use('/models', modelRouter);
      expressApp.use('/chat', chatRouter);

      // Start the Express server
      const port = parseInt(process.env.SERVER_PORT || '8080');
      const host = process.env.SERVER_HOST || 'localhost';
      
      expressApp.listen(port, host, () => {
        console.log(`🚀 Express Server running on http://${host}:${port}`);
        console.log(`📊 Health check: http://${host}:${port}/mcp/health`);
        console.log(`🔧 MCP endpoints: http://${host}:${port}/mcp/*`);
        console.log(`🤖 Agent endpoints: http://${host}:${port}/agents/*`);

        console.log(`🧠 Model endpoints: http://${host}:${port}/models/*`);
        console.log(`💬 Chat endpoints: http://${host}:${port}/chat/*`);

        // Create IPC handlers AFTER the server is listening
        console.log('🔧 Setting up IPC-to-REST adapter...');
        const ipcAdapter = createCommonIPCHandlers(expressApp, `http://${host}:${port}`);
        console.log('✅ IPC-to-REST adapter created successfully');
        console.log('🔌 IPC handlers created for: sendChatMessage, getChatModels, getChatHealth, getAgentTools, executeTool');

        // Add a simple test IPC handler to verify basic functionality
        ipcMain.handle('testIPC', async (event, args) => {
          console.log('🔧 Test IPC handler called with:', args);
          return { success: true, message: 'IPC is working!', args };
        });
        console.log('✅ Test IPC handler registered');
      });

      // Start the MCP server
      await mcpRouter.startMCPServer();
      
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
      
      console.log('✅ All services initialized successfully')
    } catch (err) {
      console.error('⚠️ Failed to start MCP Service and Express Server:', err)
    }
  } catch (error) {
    console.error('❌ Failed to initialize services:', error)
  }

  mainWindow.on('closed', () => { 
    mainWindow = null 
  })
}

app.whenReady().then(createWindow)

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
})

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
  } catch {}
})
