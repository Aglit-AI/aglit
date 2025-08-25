import { BaseLLMClient, LLMRequest, LLMResponse } from './base-llm-client.js';

export interface OllamaRequest extends LLMRequest {
  prompt: string;
  messages?: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
}

export class OllamaClient extends BaseLLMClient {
  protected baseUrl = 'http://localhost:11434';
  protected model = 'gemma3:4b';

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
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    return response;
  }

  protected formatRequest(request: OllamaRequest): any {
    // Convert messages to prompt format if provided
    const prompt = request.prompt || this.convertMessagesToPrompt(request.messages || []);
    
    return {
      model: request.model || this.model,
      prompt: prompt,
      temperature: request.temperature || 0.1, // Higher temperature for more creative responses
      num_predict: Math.min(request.max_tokens || 8000, 8000), // Cap at 4000 to prevent memory issues
      stream: request.stream || false,
      top_k: 64, // Increase diversity
      top_p: 0.95, // Nucleus sampling
      repeat_penalty: 1.2, // Reduce repetition
      stop: ['<end_of_turn>', '<start_of_turn>user', '<start_of_turn>model'] // Stop tokens to prevent malformed output
    };
  }

  protected extractContent(response: any): string {
    // For non-streaming responses, we need to parse the JSON
    if (response.json) {
      return response.json().then((data: any) => data.response);
    }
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
    
    let prompt = '';
    
    // Process messages in order to build proper conversation history
    for (const message of messages) {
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
