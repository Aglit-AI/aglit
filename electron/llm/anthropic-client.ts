import { BaseLLMClient, LLMRequest, LLMResponse } from './base-llm-client.js';
import { singleton } from 'tsyringe';

export interface AnthropicRequest extends LLMRequest {
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
}

@singleton()
export class AnthropicClient extends BaseLLMClient {
  protected baseUrl = 'https://api.anthropic.com';
  protected model = 'claude-3-5-sonnet-latest';
  private apiKey: string;

  constructor() {
    super();
    this.apiKey = process.env.ANTHROPIC_API_KEY || '';
    if (!this.apiKey) {
      console.warn('⚠️ Anthropic API key not found in environment variables - Anthropic client will be disabled');
    }
  }

  protected async makeRequest(request: any): Promise<any> {
    if (!this.apiKey) {
      throw new Error('Anthropic API key not available');
    }

    console.log('🔵 Using Anthropic');
    console.log('🔍 Anthropic Request:', JSON.stringify(request, null, 2));

    const response = await fetch(`${this.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(request),
      signal: request._signal,
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.log('❌ Anthropic Error Response:', errorText);
      throw new Error(`Anthropic API error: ${response.status} - ${response.statusText} - ${errorText}`);
    }

    return response;
  }

  protected formatRequest(request: AnthropicRequest): any {
    return {
      model: request.model || this.model,
      messages: request.messages,
      max_tokens: request.max_tokens || 800,
      temperature: request.temperature || 1,
      stream: request.stream || false
    };
  }

  protected extractContent(response: any): string {
    const data = response.json ? response : response;
    return data.content[0].text;
  }

  protected extractUsage(response: any): any {
    const data = response.json ? response : response;
    return data.usage;
  }

  protected parseStreamingLines(chunk: string): string[] {
    return chunk.split('\n').filter(l => l.trim().startsWith('data:'));
  }

  protected parseStreamingData(line: string): { content?: string; done?: boolean } {
    const dataStr = line.replace(/^data:\s*/, '');
    if (dataStr === '[DONE]') {
      return { done: true };
    }
    
    const json = JSON.parse(dataStr);
    if (json.type === 'content_block_delta' && json.delta.type === 'text_delta') {
      return {
        content: json.delta.text,
        done: false
      };
    }
    
    if (json.type === 'message_stop') {
      return { done: true };
    }
    
    return { done: false };
  }
}
