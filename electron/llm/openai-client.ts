import { BaseLLMClient, LLMRequest, LLMResponse } from './base-llm-client.js';
import { singleton } from 'tsyringe';

export interface OpenAIRequest extends LLMRequest {
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
}

@singleton()
export class OpenAIClient extends BaseLLMClient {
  protected baseUrl = 'https://api.openai.com/v1';
  protected model = 'gpt-4o-mini';
  private apiKey: string;

  constructor() {
    super();
    this.apiKey = process.env.OPENAI_API_KEY || '';
    if (!this.apiKey) {
      console.warn('⚠️ OpenAI API key not found in environment variables - OpenAI client will be disabled');
    }
  }

  protected async makeRequest(request: any): Promise<any> {
    if (!this.apiKey) {
      throw new Error('OpenAI API key not available');
    }

    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(request),
      // internal field to support cancellation
      signal: request._signal,
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error(`OpenAI API error: ${response.status} - ${response.statusText} - ${errorText}`);
      throw new Error(`OpenAI API error: ${response.status} - ${response.statusText} - ${errorText}`);
    }

    return response;
  }

  protected formatRequest(request: OpenAIRequest): any {
    return {
      model: request.model || this.model,
      messages: request.messages,
      max_tokens: request.max_tokens || 4000,
      temperature: request.temperature || 0.1,
      stream: request.stream || false
    };
  }

  protected extractContent(response: any): string {
    const data = response.json ? response : response;
    return data.choices[0].message.content;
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
    return {
      content: json.choices?.[0]?.delta?.content,
      done: json.choices?.[0]?.finish_reason === 'stop'
    };
  }
}
