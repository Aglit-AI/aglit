import { ipcMain, BrowserWindow, BrowserView } from 'electron';
import { OpenAIClient } from '../llm/openai-client.js';
import { AnthropicClient } from '../llm/anthropic-client.js';

export class SimpleIPCService {
  private mainWindow!: BrowserWindow;
  private static handlersRegistered = false;
  private openaiClient: OpenAIClient;
  private anthropicClient: AnthropicClient;
  private browserViews = new Map<string, BrowserView>();

  constructor() {
    this.openaiClient = new OpenAIClient();
    this.anthropicClient = new AnthropicClient();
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
    
    SimpleIPCService.handlersRegistered = true;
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
