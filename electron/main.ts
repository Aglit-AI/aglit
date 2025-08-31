import { app, BrowserWindow } from 'electron'
import * as path from 'path'
import * as url from 'url'
import * as dotenv from 'dotenv'
import 'reflect-metadata'
import { container } from 'tsyringe'
import { MCPService } from './core/mcp-service.js'
import { createMCPRouter } from './routers/mcp-router/index.js'
import { createIPCRouter } from './routers/ipc-router.js'
import { OllamaInstaller } from './core/ollama-installer.js'

dotenv.config()

const isDev = process.env.NODE_ENV !== 'production'

let mainWindow: BrowserWindow | null = null
let mcpService: MCPService | null = null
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
      
      // Initialize MCP Service
      mcpService = new MCPService({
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

      // Initialize the MCP service
      await mcpService.initialize();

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

      // Create and mount the MCP router
      const mcpRouter = createMCPRouter({
        oauthManager: mcpService.getOAuthManager(),
        toolRegistry: mcpService.getToolRegistry(),
        mcpServer: mcpService.getMCPServer()
      });

      // Create and mount the IPC router
      const ipcRouter = createIPCRouter({
        mainWindow,
        ollamaInstaller
      });

      // Mount routers
      expressApp.use('/mcp', mcpRouter);
      expressApp.use('/ipc', ipcRouter);

      // Start the Express server
      const port = parseInt(process.env.SERVER_PORT || '8080');
      const host = process.env.SERVER_HOST || 'localhost';
      
      expressApp.listen(port, host, () => {
        console.log(`🚀 Express Server running on http://${host}:${port}`);
        console.log(`📊 Health check: http://${host}:${port}/mcp/health`);
        console.log(`🔧 MCP endpoints: http://${host}:${port}/mcp/*`);
        console.log(`🔌 IPC endpoints: http://${host}:${port}/ipc/*`);
      });

      // Start the MCP server
      await mcpService.startMCPServer();
      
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
    if (mcpService) {
      await mcpService.stopMCPServer();
      mcpService = null;
    }
    if (expressApp) {
      // Close the Express server
      expressApp.close();
      expressApp = null;
    }
  } catch {}
})
