import { app, BrowserWindow } from 'electron'
import * as path from 'path'
import * as url from 'url'
import * as dotenv from 'dotenv'
import 'reflect-metadata'
import { container } from 'tsyringe'
import { SimpleIPCService } from './core/ipc-service.js'
import { ReasoningOrchestrator } from './core/reasoning-orchestrator.js'
import { ToolExecutor } from './tools/tool-executor.js'
import { ToolRegistry } from './tools/tool-registry.js'
import { BrowserManager } from './core/browser-manager.js'
import { LLMService } from './core/llm-service.js'
import { ModelService } from './core/model-service.js'

dotenv.config()

const isDev = process.env.NODE_ENV !== 'production'

let mainWindow: BrowserWindow | null = null
let ipcService: SimpleIPCService | null = null
let reasoningOrchestrator: ReasoningOrchestrator | null = null
let toolExecutor: ToolExecutor | null = null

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
    
    // Initialize tool executor
    toolExecutor = container.resolve(ToolExecutor)
    await toolExecutor.initialize()
    console.log('✅ Tool executor initialized')
    
    // Initialize reasoning orchestrator
    reasoningOrchestrator = container.resolve(ReasoningOrchestrator)
    await reasoningOrchestrator.initialize()
    console.log('✅ Reasoning orchestrator initialized')
    
    // Initialize LLM service
    const llmService = container.resolve(LLMService)
    await llmService.initialize()
    console.log('✅ LLM service initialized')
    
    // Initialize Model service
    const modelService = container.resolve(ModelService)
    console.log('✅ Model service initialized')
    
    // Initialize IPC service
    ipcService = container.resolve(SimpleIPCService)
    ipcService.setMainWindow(mainWindow)
    await ipcService.setupHandlers()
    console.log('✅ IPC service initialized')
    
    console.log('✅ All services initialized successfully')
  } catch (error) {
    console.error('❌ Failed to initialize services:', error)
  }

  mainWindow.on('closed', () => { 
    mainWindow = null 
    // Cleanup services
    if (toolExecutor) {
      toolExecutor.cleanup()
    }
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
