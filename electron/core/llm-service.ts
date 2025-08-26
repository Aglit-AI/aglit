import { OpenAIClient, OpenAIRequest } from '../llm/openai-client.js';
import { AnthropicClient } from '../llm/anthropic-client.js';
import { OllamaClient, OllamaRequest } from '../llm/ollama-client.js';
import { LLMRequest, LLMResponse } from '../llm/base-llm-client.js';
import { singleton, inject } from 'tsyringe';

export interface LLMStreamResponse {
  success: boolean;
  response?: { content: string };
  error?: string;
}

@singleton()
export class LLMService {
  private isInitialized = false;

  constructor(
    @inject(OpenAIClient) private openaiClient: OpenAIClient,
    @inject(AnthropicClient) private anthropicClient: AnthropicClient,
    @inject(OllamaClient) private ollamaClient: OllamaClient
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
  private getModel(requestModel?: string, requestProvider?: string): string {
    const provider = requestProvider || this.getProvider();
    
    if (provider === 'openai') {
      return requestModel || process.env.OPENAI_MODEL || 'gpt-4o-mini';
    } else if (provider === 'anthropic') {
      return requestModel || process.env.ANTHROPIC_MODEL || 'claude-3-5-sonnet';
    } else {
      // Ollama models - map gemma-3-270m to the correct Ollama model name
      if (requestModel === 'gemma-3-270m') {
        return 'gemma3:270m';
      } else if (requestModel === 'gemma-3-2b') {
        return 'gemma3:2b';
      } else if (requestModel === 'gemma-3-4b') {
        return 'gemma3:4b';
      } else if (requestModel === 'llama3.2:3b') {
        return 'llama3.2:3b';
      } else if (requestModel === 'llama3.2:8b') {
        return 'llama3.2:8b';
      }
      return requestModel || process.env.OLLAMA_MODEL || 'gemma3:270m';
    }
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
      
      // If using Ollama, ensure the required model is installed
      if (!this.hasOpenAI() && this.ollamaClient) {
        const requiredModel = this.getModel();
        console.log(`📦 Ensuring Ollama model '${requiredModel}' is installed...`);
        
        try {
          const modelReady = await this.ollamaClient.ensureModel(requiredModel);
          if (!modelReady) {
            console.warn(`⚠️ Failed to install model '${requiredModel}'`);
            // Continue initialization even if model installation fails
          } else {
            console.log(`✅ Model '${requiredModel}' is ready`);
          }
        } catch (error) {
          console.warn(`⚠️ Model installation check failed:`, error);
          // Continue initialization even if model installation fails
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
      const model = this.getModel(request.model, request.provider);
      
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
      const provider = this.getProvider(request.provider);
      const model = this.getModel(request.model, request.provider);
      
      console.log('🤖 === LLM STREAMING REQUEST ===');
      console.log('📝 Messages:', request.messages ? `${request.messages.length} messages` : 'No messages');
      console.log('🔧 Model:', model);
      console.log('📊 Max Tokens:', request.max_tokens);
      console.log('🌡️ Temperature:', request.temperature);
      console.log('🤖 === END LLM REQUEST ===');

      if (provider === 'openai' && this.openaiClient) {
        // OpenAI streaming
        const openAIRequest: OpenAIRequest = {
          messages: request.messages || [{ role: 'user', content: request.prompt }],
          model: model,
          temperature: request.temperature,
          max_tokens: request.max_tokens
        };
        
        const response = await this.openaiClient.generateStreamingResponse(openAIRequest, sender);
        console.log('LLM streaming generation successful:', response);
        return { success: true, response: { content: response.content || '' } };
      } else if (provider === 'anthropic' && this.anthropicClient) {
        // Anthropic streaming
        const anthropicRequest = {
          messages: request.messages || [{ role: 'user', content: request.prompt }],
          model: model,
          temperature: request.temperature,
          max_tokens: request.max_tokens
        };
        
        const response = await this.anthropicClient.generateStreamingResponse(anthropicRequest, sender);
        console.log('LLM streaming generation successful:', response);
        return { success: true, response: { content: response.content || '' } };
      } else if (provider === 'ollama' && this.ollamaClient) {
        // Ollama streaming
        const ollamaRequest: OllamaRequest = {
          prompt: request.prompt,
          messages: request.messages,
          model: model,
          temperature: request.temperature || 0.3,
          max_tokens: request.max_tokens || 8000
        };
        
        const response = await this.ollamaClient.generateStreamingResponse(ollamaRequest, sender);
        console.log('LLM streaming generation successful:', response);
        return { success: true, response: { content: response.content || '' } };
      } else {
        return { success: false, error: 'No LLM client available' };
      }
    } catch (error) {
      console.error('LLM streaming generation failed:', error);
      return { success: false, error: String(error) };
    }
  }

  /**
   * Get LLM service status
   */
  async getStatus(): Promise<any> {
    const provider = this.getProvider();
    const model = this.getModel();
    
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
