import { app, BrowserWindow } from 'electron'
import * as path from 'path'
import * as url from 'url'
import * as dotenv from 'dotenv'
import 'reflect-metadata'
import { container } from 'tsyringe'
import { SimpleIPCService } from './core/ipc-service.js'
import { spawn, ChildProcess } from 'child_process'

import { LLMService } from './core/llm-service.js'
import { ModelService } from './core/model-service.js'
import { OllamaInstaller } from './core/ollama-installer.js'
import { OpenAIClient } from './llm/openai-client.js'
import { AnthropicClient } from './llm/anthropic-client.js'
import { OllamaClient } from './llm/ollama-client.js'

dotenv.config()

const isDev = process.env.NODE_ENV !== 'production'

let mainWindow: BrowserWindow | null = null
let ipcService: SimpleIPCService | null = null
let mcpProcess: ChildProcess | null = null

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

  // Initialize services with dependency injection
  try {
    console.log('🔧 Initializing services...')
    
    // Initialize LLM clients first
    const openaiClient = container.resolve(OpenAIClient)
    const anthropicClient = container.resolve(AnthropicClient)
    const ollamaClient = container.resolve(OllamaClient)
    console.log('✅ LLM clients initialized')
    

    // Initialize LLM service
    const llmService = container.resolve(LLMService)
    await llmService.initialize()
    console.log('✅ LLM service initialized')
    
    // Initialize Model service
    const modelService = container.resolve(ModelService)
    console.log('✅ Model service initialized')
    
    // Initialize Ollama installer
    const ollamaInstaller = container.resolve(OllamaInstaller)
    console.log('✅ Ollama installer initialized')
    
    // Initialize IPC service
    ipcService = container.resolve(SimpleIPCService)
    ipcService.setMainWindow(mainWindow)
    await ipcService.setupHandlers()
    console.log('✅ IPC service initialized')

    // Start MCP Integration Server as a child Node process
    try {
      const entry = path.join(__dirname, 'mcp-server', 'index.js')
      console.log('🚀 Starting MCP Integration Server...')
      
      mcpProcess = spawn(process.execPath, [entry], {
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'], // Capture stdout and stderr
        detached: false,
      })
      
      // Forward MCP server logs to main process console
      if (mcpProcess.stdout) {
        mcpProcess.stdout.on('data', (data) => {
          console.log(`[MCP Server] ${data.toString().trim()}`)
        })
      }
      
      if (mcpProcess.stderr) {
        mcpProcess.stderr.on('data', (data) => {
          console.error(`[MCP Server Error] ${data.toString().trim()}`)
        })
      }
      
      mcpProcess.on('error', (error) => {
        console.error('❌ MCP Integration Server failed to start:', error)
      })
      
      mcpProcess.on('exit', (code, signal) => {
        if (code !== null) {
          console.log(`[MCP Server] Process exited with code ${code}`)
        } else if (signal !== null) {
          console.log(`[MCP Server] Process killed with signal ${signal}`)
        }
      })
      
      console.log('✅ MCP Integration Server process spawned')
    } catch (err) {
      console.error('⚠️ Failed to spawn MCP Integration Server:', err)
    }
    
    console.log('✅ All services initialized successfully')
  } catch (error) {
    console.error('❌ Failed to initialize services:', error)
  }

  mainWindow.on('closed', () => { 
    mainWindow = null 
    if (ipcService) {
      ipcService.cleanup()
    }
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
    if (mcpProcess) {
      try { mcpProcess.kill(); } catch {}
      mcpProcess = null
    }
  } catch {}
})
