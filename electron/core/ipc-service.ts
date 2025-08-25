import { ipcMain, BrowserWindow } from 'electron';
import { OpenAIClient } from '../llm/openai-client.js';
import { AnthropicClient } from '../llm/anthropic-client.js';

export class SimpleIPCService {
  private mainWindow!: BrowserWindow;
  private static handlersRegistered = false;
  private openaiClient: OpenAIClient;
  private anthropicClient: AnthropicClient;

  constructor() {
    this.openaiClient = new OpenAIClient();
    this.anthropicClient = new AnthropicClient();
    console.log('✅ SimpleIPCService constructed');
  }

  setMainWindow(mainWindow: BrowserWindow) {
    this.mainWindow = mainWindow;
  }

  async setupHandlers() {
    if (SimpleIPCService.handlersRegistered) {
      console.log('⚠️ IPC handlers already registered, skipping...');
      return;
    }
    
    this.setupChatHandlers();
    
    SimpleIPCService.handlersRegistered = true;
    console.log('✅ Simple IPC handlers registered');
  }

  private setupChatHandlers() {
    // Chat handler using the LLM clients
    ipcMain.handle('chat:send', async (event, args: { provider: 'openai'|'anthropic', messages: {role:'user'|'assistant'|'system', content:string}[], model?: string }) => {
      const provider = args.provider;
      const request = {
        model: args.model,
        messages: args.messages,
        temperature: 1,
        stream: true
      };

      try {
        if (provider === 'openai') {
          const result = await this.openaiClient.generateStreamingResponse(request, event.sender);
          return result;
        } else {
          const result = await this.anthropicClient.generateStreamingResponse(request, event.sender);
          return result;
        }
      } catch (error) {
        console.error(`${provider} API error:`, error);
        throw error;
      }
    });

    // Legacy handlers for backward compatibility
    ipcMain.handle('llm-request', async (event, request: any) => {
      try {
        const provider = request.provider || 'openai';
        const client = provider === 'openai' ? this.openaiClient : this.anthropicClient;
        return await client.generateResponse(request);
      } catch (error) {
        console.error('LLM request failed:', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('llm-request-stream', async (event, request: any) => {
      try {
        const provider = request.provider || 'openai';
        const client = provider === 'openai' ? this.openaiClient : this.anthropicClient;
        return await client.generateStreamingResponse(request, event.sender);
      } catch (error) {
        console.error('LLM stream request failed:', error);
        return { success: false, error: String(error) };
      }
    });
  }
}
