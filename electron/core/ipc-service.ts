import { ipcMain, BrowserWindow, BrowserView } from 'electron';
import { singleton, inject } from 'tsyringe';
import { LLMService } from './llm-service.js';
import { ModelService } from './model-service.js';
import { OllamaInstaller } from './ollama-installer.js';

@singleton()
export class SimpleIPCService {
  private mainWindow!: BrowserWindow;
  private static handlersRegistered = false;
  private browserViews = new Map<string, BrowserView>();

  constructor(
    @inject(LLMService) private llmService: LLMService,
    @inject(ModelService) private modelService: ModelService,
    @inject(OllamaInstaller) private ollamaInstaller: OllamaInstaller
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
    this.setupOllamaHandlers();
    
    SimpleIPCService.handlersRegistered = true;
  }

  private setupChatHandlers() {
    // AI Chat handler with tool support
    ipcMain.handle('sendChatMessage', async (event, args: { messages: {role:'user'|'assistant'|'system', content:string}[], provider?: string, model?: string }) => {
      try {
        const { messages, provider = 'ollama', model = 'gemma3:4b' } = args;
        
        console.log('🤖 AI Chat request:', { provider, model, messageCount: messages.length });
        
        // For Ollama, use direct API call
        if (provider === 'ollama') {
          return await this.handleOllamaChat(messages, model, event.sender);
        }
        
        // For other providers, use existing LLM service
        const request = {
          provider: provider as 'openai'|'anthropic'|'ollama',
          model: model,
          messages: messages,
          temperature: 0.7,
          max_tokens: 2048
        };

        const result = await this.llmService.generateStreamingResponse(request, event.sender);
        return result;
      } catch (error) {
        console.error('AI Chat error:', error);
        throw error;
      }
    });

    // Chat stream listener setup
    ipcMain.handle('onChatStream', (event, callback) => {
      // This is handled by the streaming response methods
      return true;
    });

    // Chat stream listener cleanup
    ipcMain.handle('removeChatStreamListener', (event) => {
      // This is handled by the streaming response methods
      return true;
    });

    // Legacy chat handler using the LLM service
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

    // Lightweight Browser Agent handler to avoid "no handler" errors
    ipcMain.handle('browser-agent:execute', async (event, args: { userRequest: string, conversationHistory?: Array<{ role: string; content: string }> }) => {
      try {
        // Emit a couple of progress messages to the renderer so the UI shows activity
        event.sender.send('browser-agent:stream', { text: 'Planning browser steps…', done: false });
        event.sender.send('browser-agent:stream', { text: 'No browser automation configured. Skipping.', done: false });
        // Final signal
        event.sender.send('browser-agent:stream', { text: '', done: true });

        return { success: true, result: { status: 'skipped', reason: 'No browser agent configured', request: args?.userRequest || '' } };
      } catch (error) {
        console.error('browser-agent:execute error:', error);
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

  private setupOllamaHandlers() {
    // Check Ollama installation
    ipcMain.handle('ollama:check-installation', async () => {
      try {
        return await this.ollamaInstaller.checkInstallation();
      } catch (error) {
        console.error('Ollama installation check error:', error);
        throw error;
      }
    });

    // Install Ollama
    ipcMain.handle('ollama:install', async () => {
      try {
        return await this.ollamaInstaller.installOllama();
      } catch (error) {
        console.error('Ollama installation error:', error);
        throw error;
      }
    });

    // Download models with priority
    ipcMain.handle('ollama:download-models', async (event, priorityModels: string[]) => {
      try {
        await this.ollamaInstaller.downloadModels(priorityModels);
        return { success: true };
      } catch (error) {
        console.error('Model download error:', error);
        throw error;
      }
    });

    // Get Ollama status
    ipcMain.handle('ollama:get-status', async () => {
      try {
        return this.ollamaInstaller.getStatus();
      } catch (error) {
        console.error('Ollama status error:', error);
        throw error;
      }
    });

    // Get best available model
    ipcMain.handle('ollama:get-best-model', async () => {
      try {
        return this.ollamaInstaller.getBestAvailableModel();
      } catch (error) {
        console.error('Best model check error:', error);
        throw error;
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

    // Start text selection mode
    ipcMain.handle('browser-view:start-selection', async (event, viewId: string) => {
      try {
        const browserView = this.browserViews.get(viewId);
        if (browserView) {
          // Inject JavaScript to listen for text selection
          const injectionScript = `
            (function() {
              // Remove any existing listeners
              if (window.__selectionListener) {
                document.removeEventListener('mouseup', window.__selectionListener);
                document.removeEventListener('keyup', window.__selectionListener);
              }
              
              // Create new selection listener
              window.__selectionListener = function() {
                const selection = window.getSelection();
                if (selection && selection.toString().trim()) {
                  const selectedText = selection.toString().trim();
                  console.log('TEXT_SELECTED:', selectedText);
                }
              };
              
              // Add event listeners
              document.addEventListener('mouseup', window.__selectionListener);
              document.addEventListener('keyup', window.__selectionListener);
              
              console.log('Text selection mode activated');
              return true;
            })();
          `;
          
          await browserView.webContents.executeJavaScript(injectionScript);
          
          // Listen for console messages from the injected script
          const messageHandler = (event: any, level: number, message: string, line: number, sourceId: string) => {
            if (message.startsWith('TEXT_SELECTED:')) {
              const selectedText = message.substring('TEXT_SELECTED:'.length).trim();
              // Forward the selected text to the renderer process
              this.mainWindow?.webContents.send('browser-view:text-selected', {
                viewId,
                text: selectedText
              });
            }
          };
          
          // Clean up any existing listeners and add new one
          browserView.webContents.removeAllListeners('console-message');
          browserView.webContents.on('console-message', messageHandler);
          
          return { success: true };
        }
        return { success: false, error: 'Browser view not found' };
      } catch (error) {
        console.error('Failed to start selection mode:', error);
        throw error;
      }
    });

    // Stop text selection mode
    ipcMain.handle('browser-view:stop-selection', async (event, viewId: string) => {
      try {
        const browserView = this.browserViews.get(viewId);
        if (browserView) {
          // Remove the selection listeners
          const cleanupScript = `
            (function() {
              if (window.__selectionListener) {
                document.removeEventListener('mouseup', window.__selectionListener);
                document.removeEventListener('keyup', window.__selectionListener);
                window.__selectionListener = null;
                console.log('Text selection mode deactivated');
              }
            })();
          `;
          
          await browserView.webContents.executeJavaScript(cleanupScript);
          browserView.webContents.removeAllListeners('console-message');
          
          return { success: true };
        }
        return { success: false, error: 'Browser view not found' };
      } catch (error) {
        console.error('Failed to stop selection mode:', error);
        throw error;
      }
    });

    // Destroy all browser views
    ipcMain.handle('browser-view:destroy-all', async () => {
      try {
        this.destroyAllBrowserViews();
        return { success: true };
      } catch (error) {
        console.error('Failed to destroy all browser views:', error);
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

  // Method to destroy all browser views immediately
  destroyAllBrowserViews() {
    console.log('🧹 Destroying all browser views immediately...');
    for (const [viewId, browserView] of this.browserViews.entries()) {
      try {
        this.mainWindow?.removeBrowserView(browserView);
        console.log(`Browser view destroyed: ${viewId}`);
      } catch (error) {
        console.error(`Failed to destroy browser view ${viewId}:`, error);
      }
    }
    this.browserViews.clear();
    console.log('✅ All browser views destroyed');
  }

  private async handleOllamaChat(messages: {role:'user'|'assistant'|'system', content:string}[], model: string, sender: Electron.WebContents) {
    try {
      // Format messages for Ollama
      const formattedMessages = messages.map(msg => ({
        role: msg.role,
        content: msg.content
      }));

      // Add tool information to the system message
      let systemMessage = formattedMessages.find(m => m.role === 'system');
      if (!systemMessage) {
        systemMessage = { role: 'system', content: 'You are a helpful assistant.' };
        formattedMessages.unshift(systemMessage);
      }

      // Add basic tool information (we can enhance this later)
      if (systemMessage) {
        systemMessage.content += `\n\nYou can help with various tasks. Use clear, helpful responses.`;
      }

      console.log('📤 Sending to Ollama:', { model, messageCount: formattedMessages.length });

      // Call Ollama API
      const response = await fetch('http://localhost:11434/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          messages: formattedMessages,
          stream: false,
          options: {
            temperature: 0.7,
            num_predict: 2048
          }
        })
      });

      if (!response.ok) {
        throw new Error(`Ollama API error: ${response.status} ${response.statusText}`);
      }

      const data = await response.json();
      const content = data.message.content;
      
      console.log('📥 Received from Ollama:', { contentLength: content.length });

      // Simulate streaming by sending the response in chunks
      const words = content.split(' ');
      for (let i = 0; i < words.length; i++) {
        sender.send('chat-stream', { 
          text: words[i] + (i < words.length - 1 ? ' ' : ''), 
          done: i === words.length - 1 
        });
        
        // Small delay to simulate streaming
        if (i < words.length - 1) {
          await new Promise(resolve => setTimeout(resolve, 50));
        }
      }

      return { success: true, content };
    } catch (error) {
      console.error('Ollama chat failed:', error);
      throw error;
    }
  }
}
