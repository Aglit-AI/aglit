import { app, BrowserWindow, ipcMain } from 'electron'
import * as path from 'path'
import * as url from 'url'
import * as dotenv from 'dotenv'
import Anthropic from '@anthropic-ai/sdk'
import OpenAI from 'openai'

dotenv.config()

const isDev = process.env.NODE_ENV !== 'production'

let mainWindow: BrowserWindow | null = null

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 900,
    backgroundColor: '#0b0b0c',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 12, y: 12 } as any,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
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

  mainWindow.on('closed', () => { mainWindow = null })
}

app.whenReady().then(createWindow)

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
})

// ---- Providers ----
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY || '',
  baseURL: process.env.OPENAI_BASE_URL || undefined,
})

const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY || '',
})

ipcMain.handle('chat:send', async (_evt, args: { provider: 'openai'|'anthropic', messages: {role:'user'|'assistant'|'system', content:string}[], model?: string }) => {
  const provider = args.provider
  if (provider === 'openai') {
    const model = args.model || process.env.OPENAI_MODEL || 'gpt-4o-mini'
    const resp = await openai.chat.completions.create({
      model,
      messages: args.messages.map(m => ({ role: m.role as any, content: m.content })),
      temperature: 0.7
    })
    const text = resp.choices?.[0]?.message?.content || ''
    return { text }
  } else {
    const model = args.model || process.env.ANTHROPIC_MODEL || 'claude-3-5-sonnet-latest'
    const resp = await anthropic.messages.create({
      model,
      max_tokens: 800,
      temperature: 0.7,
      messages: args.messages.map(m => ({ role: m.role as any, content: m.content })),
    })
    const text = resp.content?.map((c:any)=> c.type==='text'? c.text : '').join('').trim()
    return { text }
  }
})
