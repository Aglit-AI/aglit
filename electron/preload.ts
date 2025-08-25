import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('api', {
  chat: (args: { provider: 'openai'|'anthropic', messages: {role:'user'|'assistant'|'system', content:string}[], model?: string }) =>
    ipcRenderer.invoke('chat:send', args)
})
