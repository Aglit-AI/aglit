import { ipcMain, BrowserWindow, BrowserView } from 'electron';
import { singleton, inject } from 'tsyringe';
import { LLMService } from './llm-service.js';
import { ModelService } from './model-service.js';

@singleton()
export class SimpleIPCService {
  private mainWindow!: BrowserWindow;
  private static handlersRegistered = false;
  private browserViews = new Map<string, BrowserView>();

  constructor(
    @inject(LLMService) private llmService: LLMService,
    @inject(ModelService) private modelService: ModelService
  ) {
    console.log('✅ SimpleIPCService constructed with injected LLM service');
  }

  setMainWindow(mainWindow: BrowserWindow) {
    this.mainWindow = mainWindow;
  }

  async setupHandlers() {
    if (SimpleIPCService.handlersRegistered) {
      return;
    }
    
    this.setupChatHandlers();
    this.setupBrowserViewHandlers();
    this.setupModelHandlers();
    
    SimpleIPCService.handlersRegistered = true;
  }

  private setupChatHandlers() {
    // Chat handler using the LLM service
    ipcMain.handle('chat:send', async (event, args: { provider: 'openai'|'anthropic'|'ollama', messages: {role:'user'|'assistant'|'system', content:string}[], model?: string }) => {
      const request = {
        provider: args.provider,
        model: args.model,
        messages: args.messages,
        temperature: 1,
        max_tokens: 4000
      };

      try {
        const result = await this.llmService.generateStreamingResponse(request, event.sender);
        return result;
      } catch (error) {
        console.error('LLM API error:', error);
        throw error;
      }
    });

    // Legacy handlers for backward compatibility
    ipcMain.handle('llm-request', async (event, request: any) => {
      try {
        return await this.llmService.request(request);
      } catch (error) {
        console.error('LLM request failed:', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle('llm-request-stream', async (event, request: any) => {
      try {
        return await this.llmService.generateStreamingResponse(request, event.sender);
      } catch (error) {
        console.error('LLM stream request failed:', error);
        return { success: false, error: String(error) };
      }
    });
  }

  private setupModelHandlers() {
    // Fetch all available models
    ipcMain.handle('models:fetch-all', async () => {
      try {
        const ollamaStatus = await this.modelService.checkOllamaStatus();
        const ollamaModels = ollamaStatus ? await this.modelService.fetchOllamaModels() : [];
        
        const openaiKey = process.env.OPENAI_API_KEY;
        const openaiModels = openaiKey ? await this.modelService.fetchOpenAIModels(openaiKey) : [];
        
        const anthropicKey = process.env.ANTHROPIC_API_KEY;
        const anthropicModels = anthropicKey ? await this.modelService.fetchAnthropicModels(anthropicKey) : [];
        
        return {
          ollama: ollamaModels,
          openai: openaiModels,
          anthropic: anthropicModels
        };
      } catch (error) {
        console.error('Failed to fetch models:', error);
        return { ollama: [], openai: [], anthropic: [] };
      }
    });

    // Check Ollama status
    ipcMain.handle('models:check-ollama', async () => {
      try {
        return await this.modelService.checkOllamaStatus();
      } catch (error) {
        console.error('Failed to check Ollama status:', error);
        return false;
      }
    });
  }

  private setupBrowserViewHandlers() {
    // Create a new browser view
    ipcMain.handle('browser-view:create', async (event, options: { url: string, bounds: { x: number, y: number, width: number, height: number } }) => {
      try {
        const viewId = `browser-view-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
        const browserView = new BrowserView({
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            webSecurity: true,
            allowRunningInsecureContent: false,
          }
        });

        // Set the bounds
        browserView.setBounds(options.bounds);
        
        // Load the URL
        await browserView.webContents.loadURL(options.url);
        
        // Store the browser view
        this.browserViews.set(viewId, browserView);
        
        // Add the browser view to the main window
        this.mainWindow?.addBrowserView(browserView);
        
        console.log(`Browser view created with ID: ${viewId}`);
        return viewId;
      } catch (error) {
        console.error('Failed to create browser view:', error);
        throw error;
      }
    });

    // Destroy a browser view
    ipcMain.handle('browser-view:destroy', async (event, viewId: string) => {
      try {
        const browserView = this.browserViews.get(viewId);
        if (browserView) {
          this.mainWindow?.removeBrowserView(browserView);
          this.browserViews.delete(viewId);
          console.log(`Browser view destroyed: ${viewId}`);
        }
      } catch (error) {
        console.error('Failed to destroy browser view:', error);
        throw error;
      }
    });

    // Set browser view bounds
    ipcMain.handle('browser-view:set-bounds', async (event, viewId: string, bounds: { x: number, y: number, width: number, height: number }) => {
      try {
        const browserView = this.browserViews.get(viewId);
        if (browserView) {
          browserView.setBounds(bounds);
        }
      } catch (error) {
        console.error('Failed to set browser view bounds:', error);
        throw error;
      }
    });

    // Load URL in browser view
    ipcMain.handle('browser-view:load-url', async (event, viewId: string, url: string) => {
      try {
        const browserView = this.browserViews.get(viewId);
        if (browserView) {
          await browserView.webContents.loadURL(url);
        }
      } catch (error) {
        console.error('Failed to load URL in browser view:', error);
        throw error;
      }
    });
  }

  // Cleanup method to destroy all browser views
  cleanup() {
    console.log('🧹 Cleaning up all browser views...');
    for (const [viewId, browserView] of this.browserViews.entries()) {
      try {
        this.mainWindow?.removeBrowserView(browserView);
        console.log(`Browser view destroyed during cleanup: ${viewId}`);
      } catch (error) {
        console.error(`Failed to destroy browser view ${viewId} during cleanup:`, error);
      }
    }
    this.browserViews.clear();
    console.log('✅ All browser views cleaned up');
  }
}
