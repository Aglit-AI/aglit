import { contextBridge, ipcRenderer } from 'electron'

// Expose as electronAPI to match your working implementation
contextBridge.exposeInMainWorld('electronAPI', {
  chat: (args: { provider: 'openai'|'anthropic', messages: {role:'user'|'assistant'|'system', content:string}[], model?: string }) =>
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

// Also expose as api for backward compatibility
contextBridge.exposeInMainWorld('api', {
  chat: (args: { provider: 'openai'|'anthropic', messages: {role:'user'|'assistant'|'system', content:string}[], model?: string }) =>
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
