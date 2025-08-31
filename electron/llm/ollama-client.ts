import { BaseLLMClient, LLMRequest, LLMResponse } from './base-llm-client.js';
import { singleton } from 'tsyringe';

export interface OllamaRequest extends LLMRequest {
  prompt: string;
  messages?: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
}

@singleton()
export class OllamaClient extends BaseLLMClient {
  protected baseUrl = 'http://localhost:11434';
  protected model = 'gemma3:4b-it-qat';

  constructor() {
    super();
  }

  protected async makeRequest(request: any): Promise<any> {
    console.log('🟢 Using Ollama');
    console.log('🔍 Ollama Request:', JSON.stringify(request, null, 2));

    const response = await fetch(`${this.baseUrl}/api/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(request),
      signal: request._signal,
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    // For streaming requests, return the response object
    if (request.stream) {
      return response;
    }

    // For non-streaming requests, return the parsed JSON
    return await response.json();
  }

  protected formatRequest(request: OllamaRequest): any {
    // Convert messages to prompt format if provided
    const prompt = request.prompt || this.convertMessagesToPrompt(request.messages || []);
    
    // Check prompt length to prevent context overflow
    const promptLength = prompt.length;
    console.log(`📏 Prompt length: ${promptLength} characters`);
    
    if (promptLength > 4000) {
      console.warn(`⚠️ Prompt is very long (${promptLength} chars), this might cause context overflow`);
    }
    
    return {
      model: request.model || this.model,
      prompt: prompt,
      temperature: request.temperature || 0.1,
      num_predict: Math.min(request.max_tokens || 1000, 1000), // Reduced for tool-enabled Gemma3
      stream: request.stream || false,
      top_k: 40, // Reduced for smaller model
      top_p: 0.9, // Slightly reduced
      repeat_penalty: 1.1, // Reduced penalty
      stop: ['<end_of_turn>', '<start_of_turn>user', '<start_of_turn>model'] // Stop tokens to prevent malformed output
    };
  }

  protected extractContent(response: any): string {
    // For non-streaming responses, response is already parsed JSON
    return response.response || '';
  }

  protected extractUsage(response: any): any {
    // Ollama doesn't provide usage stats in the same format as OpenAI
    return {
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0
    };
  }

  protected parseStreamingLines(chunk: string): string[] {
    return chunk.split('\n').filter(line => line.trim());
  }

  protected parseStreamingData(line: string): { content?: string; done?: boolean } {
    const data = JSON.parse(line);
    
    // Add debugging for empty responses
    if (data.done && (!data.response || data.response.trim() === '')) {
      console.warn('⚠️ Ollama returned empty response, this might indicate context overflow or model limits');
    }
    
    return {
      content: data.response,
      done: data.done
    };
  }

  /**
   * Convert OpenAI-style messages to Gemma 3's proper conversation format
   * Following Gemma 3 best practices: https://ai.google.dev/gemma/docs/conversation
   */
  public convertMessagesToPrompt(messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>): string {
    if (!messages || messages.length === 0) {
      return '';
    }
    
    // Limit conversation history to prevent context overflow
    // Keep only the last 10 messages (5 exchanges) to stay within context limits
    const limitedMessages = messages.slice(-10);
    
    let prompt = '';
    
    // Process messages in order to build proper conversation history
    for (const message of limitedMessages) {
      if (message.role === 'system') {
        // System message becomes the initial user turn
        prompt += `<start_of_turn>user
${message.content}<end_of_turn>
`;
      } else if (message.role === 'user') {
        // User messages start new turns
        prompt += `<start_of_turn>user
${message.content}<end_of_turn>
`;
      } else if (message.role === 'assistant') {
        // Assistant messages are model responses
        prompt += `<start_of_turn>model
${message.content}<end_of_turn>
`;
      }
    }
    
    // Add the final model turn start for the current response
    prompt += `<start_of_turn>model
`;
    
    return prompt;
  }

  /**
   * Ensure the required model is available
   */
  async ensureModel(model: string): Promise<boolean> {
    try {
      // Check if model exists
      const response = await fetch(`${this.baseUrl}/api/tags`);
      if (!response.ok) {
        console.warn(`⚠️ Could not check model availability: ${response.statusText}`);
        return false;
      }

      const data = await response.json();
      const modelExists = data.models?.some((m: any) => m.name === model);

      if (modelExists) {
        console.log(`✅ Model '${model}' is already available`);
        return true;
      }

      // Pull the model
      console.log(`📦 Pulling model '${model}'...`);
      const pullResponse = await fetch(`${this.baseUrl}/api/pull`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: model })
      });

      if (!pullResponse.ok) {
        console.warn(`⚠️ Failed to pull model '${model}': ${pullResponse.statusText}`);
        return false;
      }

      console.log(`✅ Model '${model}' pulled successfully`);
      return true;
    } catch (error) {
      console.warn(`⚠️ Model availability check failed:`, error);
      return false;
    }
  }
}
