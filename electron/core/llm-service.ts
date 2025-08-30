import { OpenAIClient, OpenAIRequest } from '../llm/openai-client.js';
import { AnthropicClient } from '../llm/anthropic-client.js';
import { OllamaClient, OllamaRequest } from '../llm/ollama-client.js';
import { LLMResponse } from '../llm/base-llm-client.js';
import { singleton, inject } from 'tsyringe';
import { OllamaInstaller } from './ollama-installer.js';

export interface LLMStreamResponse {
  success: boolean;
  response?: { content: string };
  error?: string;
}

@singleton()
export class LLMService {
  private isInitialized = false;
  private activeControllers = new Map<number, AbortController>();

  constructor(
    @inject(OpenAIClient) private openaiClient: OpenAIClient,
    @inject(AnthropicClient) private anthropicClient: AnthropicClient,
    @inject(OllamaClient) private ollamaClient: OllamaClient,
    @inject(OllamaInstaller) private ollamaInstaller: OllamaInstaller
  ) {
    console.log('✅ LLMService constructed with injected clients');
  }

  /**
   * Helper method to determine if OpenAI is available
   */
  private hasOpenAI(): boolean {
    return !!this.openaiClient && !!process.env.OPENAI_API_KEY;
  }

  /**
   * Helper method to get the appropriate model for requests
   */
  private async getModel(requestModel?: string, requestProvider?: string): Promise<string> {
    const provider = requestProvider || this.getProvider();
    
    if (provider === 'openai') {
      return requestModel || process.env.OPENAI_MODEL || 'gpt-4o-mini';
    } else if (provider === 'anthropic') {
      return requestModel || process.env.ANTHROPIC_MODEL || 'claude-3-5-sonnet';
    } else {
      // For Ollama, try to get the best available model
      if (requestModel) {
        // If a specific model is requested, use it
        return this.mapModelName(requestModel);
      }
      
      // Otherwise, get the best available model
      try {
        const bestModel = this.ollamaInstaller.getBestAvailableModel();
        if (bestModel) {
          console.log(`🎯 Using best available Ollama model: ${bestModel}`);
          return bestModel;
        }
      } catch (error) {
        console.warn('Failed to get best available model, using default:', error);
      }
      
      return this.mapModelName(process.env.OLLAMA_MODEL || 'gemma3:270m');
    }
  }

  /**
   * Map model names to Ollama format
   */
  private mapModelName(modelName: string): string {
    const modelMap: Record<string, string> = {
      'gemma-3-270m': 'gemma3:270m',
      'gemma-3-2b': 'gemma3:2b',
      'gemma-3-4b': 'gemma3:4b',
      'llama3.2:3b': 'llama3.2:3b',
      'llama3.2:8b': 'llama3.2:8b'
    };
    
    return modelMap[modelName] || modelName;
  }

  /**
   * Helper method to get the current provider
   */
  private getProvider(requestProvider?: string): 'openai' | 'anthropic' | 'ollama' {
    if (requestProvider) {
      return requestProvider as 'openai' | 'anthropic' | 'ollama';
    }
    const provider = this.hasOpenAI() ? 'openai' : 'ollama';
    console.log(`🔍 Provider selection: ${provider}`);
    return provider;
  }

  /**
   * Initialize the LLM service
   */
  async initialize(): Promise<boolean> {
    if (this.isInitialized) return true;
    
    try {
      console.log('🤖 Initializing LLM service...');
      
      // If using Ollama, ensure the service is running and the required model is available
      if (!this.hasOpenAI() && this.ollamaClient) {
        // Ensure the Ollama daemon is running (install/start if needed)
        const running = await this.ollamaInstaller.ensureRunning();
        if (!running) {
          console.warn('⚠️ Ollama service is not running and could not be started.');
        } else {
          const requiredModel = await this.getModel();
          console.log(`📦 Ensuring Ollama model '${requiredModel}' is installed...`);
          try {
            const modelReady = await this.ollamaClient.ensureModel(requiredModel);
            if (!modelReady) {
              console.warn(`⚠️ Failed to install model '${requiredModel}'`);
            } else {
              console.log(`✅ Model '${requiredModel}' is ready`);
            }
          } catch (error) {
            console.warn(`⚠️ Model installation check failed:`, error);
          }
        }
      }
      
      this.isInitialized = true;
      return true;
    } catch (error) {
      console.error('❌ Failed to initialize LLM service:', error);
      return false;
    }
  }

  /**
   * Make a standard LLM request (non-streaming)
   */
  async request(request: any): Promise<LLMResponse> {
    if (!this.isInitialized) {
      const initialized = await this.initialize();
      if (!initialized) {
        return { success: false, error: 'LLM service not initialized' };
      }
    }

    try {
      const provider = this.getProvider(request.provider);
      const model = await this.getModel(request.model, request.provider);
      
      console.log('🤖 Making LLM request:', { 
        provider,
        model: model,
        hasTemperature: !!request.temperature,
        maxTokens: request.max_tokens 
      });

      if (provider === 'openai' && this.openaiClient) {
        // OpenAI request
        const openAIRequest: OpenAIRequest = {
          messages: request.messages || [{ role: 'user', content: request.prompt }],
          model: model,
          temperature: request.temperature,
          max_tokens: request.max_tokens
        };
        
        return await this.openaiClient.generateResponse(openAIRequest);
      } else if (provider === 'anthropic' && this.anthropicClient) {
        // Anthropic request
        const anthropicRequest = {
          messages: request.messages || [{ role: 'user', content: request.prompt }],
          model: model,
          temperature: request.temperature,
          max_tokens: request.max_tokens
        };
        
        return await this.anthropicClient.generateResponse(anthropicRequest);
      } else if (provider === 'ollama' && this.ollamaClient) {
        // Ensure service is up (retry on-demand) and model available
        try { await this.ollamaInstaller.ensureRunning(); } catch {}
        try { await this.ollamaClient.ensureModel(model); } catch {}
        // Ollama request
        const ollamaRequest: OllamaRequest = {
          prompt: request.prompt,
          messages: request.messages,
          model: model,
          temperature: request.temperature || 0.3,
          max_tokens: request.max_tokens || 8000
        };
        
        return await this.ollamaClient.generateResponse(ollamaRequest);
      } else {
        return { success: false, error: 'No LLM client available' };
      }
    } catch (error) {
      console.error('LLM request failed:', error);
      return { success: false, error: String(error) };
    }
  }

  /**
   * Generate a streaming response
   */
  async generateStreamingResponse(request: any, sender?: any): Promise<LLMStreamResponse> {
    if (!this.isInitialized) {
      const initialized = await this.initialize();
      if (!initialized) {
        return { success: false, error: 'LLM service not initialized' };
      }
    }

    try {
      // Cancel any existing stream for this sender (webContents)
      const senderId: number | undefined = sender?.id;
      if (senderId && this.activeControllers.has(senderId)) {
        try { this.activeControllers.get(senderId)!.abort(); } catch {}
        this.activeControllers.delete(senderId);
      }
      // Create controller for this request
      const controller = new AbortController();
      if (senderId) this.activeControllers.set(senderId, controller);

      const provider = this.getProvider(request.provider);
      const model = await this.getModel(request.model, request.provider);
      
      console.log('🤖 === LLM STREAMING REQUEST ===');
      console.log('📝 Messages:', request.messages ? `${request.messages.length} messages` : 'No messages');
      console.log('🔧 Model:', model);
      console.log('📊 Max Tokens:', request.max_tokens);
      console.log('🌡️ Temperature:', request.temperature);
      console.log('🤖 === END LLM REQUEST ===');

      // Attach abort signal to request
      (request as any)._signal = controller.signal;

      if (provider === 'openai' && this.openaiClient) {
        // OpenAI streaming
        const openAIRequest: OpenAIRequest = {
          messages: request.messages || [{ role: 'user', content: request.prompt }],
          model: model,
          temperature: request.temperature,
          max_tokens: request.max_tokens
        };
        (openAIRequest as any)._signal = controller.signal;
        return await this.openaiClient.generateStreamingResponse(openAIRequest, sender);
      } else if (provider === 'anthropic' && this.anthropicClient) {
        // Anthropic streaming
        const anthropicRequest = {
          messages: request.messages || [{ role: 'user', content: request.prompt }],
          model: model,
          temperature: request.temperature,
          max_tokens: request.max_tokens
        };
        (anthropicRequest as any)._signal = controller.signal;
        return await this.anthropicClient.generateStreamingResponse(anthropicRequest, sender);
      } else if (provider === 'ollama' && this.ollamaClient) {
        // Ensure service is up (retry on-demand) and model available
        try { await this.ollamaInstaller.ensureRunning(); } catch {}
        try { await this.ollamaClient.ensureModel(model); } catch {}
        // Ollama streaming
        const ollamaRequest: OllamaRequest = {
          prompt: request.prompt,
          messages: request.messages,
          model: model,
          temperature: request.temperature || 0.3,
          max_tokens: request.max_tokens || 8000
        };
        (ollamaRequest as any)._signal = controller.signal;
        return await this.ollamaClient.generateStreamingResponse(ollamaRequest, sender);
      } else {
        return { success: false, error: 'No LLM client available' };
      }
    } catch (error) {
      console.error('LLM streaming generation failed:', error);
      return { success: false, error: String(error) };
    } finally {
      // Clean up controller on completion
      const senderId: number | undefined = sender?.id;
      if (senderId) {
        this.activeControllers.delete(senderId);
      }
    }
  }

  /**
   * Get LLM service status
   */
  async getStatus(): Promise<any> {
    const provider = this.getProvider();
    const model = await this.getModel();
    
    if (provider === 'ollama' && this.ollamaClient) {
      try {
        // Get available models from Ollama
        const response = await fetch('http://localhost:11434/api/tags');
        if (response.ok) {
          const data = await response.json();
          const availableModels = (data.models || []).map((m: any) => m.name);
          return {
            provider: 'ollama',
            model: model,
            availableModels: availableModels,
            isRunning: true
          };
        }
      } catch (error) {
        console.warn('Could not get Ollama models:', error);
      }
      
      return {
        provider: 'ollama',
        model: model,
        availableModels: [],
        isRunning: false
      };
    } else {
      return {
        provider: 'openai',
        model: model,
        availableModels: [model],
        isRunning: true
      };
    }
  }
}
