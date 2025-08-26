import { contextBridge, ipcRenderer } from 'electron'

// Expose as electronAPI to match your working implementation
contextBridge.exposeInMainWorld('electronAPI', {
  chat: (args: { provider: 'openai'|'anthropic'|'ollama', messages: {role:'user'|'assistant'|'system', content:string}[], model?: string }) =>
    ipcRenderer.invoke('chat:send', args),
  onChatStream: (callback: (data: { text: string, done: boolean }) => void) => {
    // Listen for both event names for compatibility
    ipcRenderer.on('chat:stream', (_event, data) => callback(data))
    ipcRenderer.on('llm-stream-chunk', (_event, data) => {
      // Convert llm-stream-chunk format to chat:stream format
      callback({ text: data.chunk, done: data.done })
    })
  },
  removeChatStreamListener: () => {
    ipcRenderer.removeAllListeners('chat:stream')
    ipcRenderer.removeAllListeners('llm-stream-chunk')
  },
  // Model API
  fetchModels: () => ipcRenderer.invoke('models:fetch-all'),
  checkOllamaStatus: () => ipcRenderer.invoke('models:check-ollama'),
  // BrowserView API methods
  createBrowserView: (options: { url: string, bounds: { x: number, y: number, width: number, height: number } }) =>
    ipcRenderer.invoke('browser-view:create', options),
  destroyBrowserView: (viewId: string) =>
    ipcRenderer.invoke('browser-view:destroy', viewId),
  setBrowserViewBounds: (viewId: string, bounds: { x: number, y: number, width: number, height: number }) =>
    ipcRenderer.invoke('browser-view:set-bounds', viewId, bounds),
  loadURL: (viewId: string, url: string) =>
    ipcRenderer.invoke('browser-view:load-url', viewId, url)
})

// Also expose as api for backward compatibility
contextBridge.exposeInMainWorld('api', {
  chat: (args: { provider: 'openai'|'anthropic'|'ollama', messages: {role:'user'|'assistant'|'system', content:string}[], model?: string }) =>
    ipcRenderer.invoke('chat:send', args),
  onChatStream: (callback: (data: { text: string, done: boolean }) => void) => {
    // Listen for both event names for compatibility
    ipcRenderer.on('chat:stream', (_event, data) => callback(data))
    ipcRenderer.on('llm-stream-chunk', (_event, data) => {
      // Convert llm-stream-chunk format to chat:stream format
      callback({ text: data.chunk, done: data.done })
    })
  },
  removeChatStreamListener: () => {
    ipcRenderer.removeAllListeners('chat:stream')
    ipcRenderer.removeAllListeners('llm-stream-chunk')
  }
})
