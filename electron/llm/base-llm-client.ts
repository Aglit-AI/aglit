import { config } from 'dotenv';

// Load environment variables
config();

export interface LLMRequest {
  model?: string;
  temperature?: number;
  max_tokens?: number;
  stream?: boolean;
  // Internal: used to carry an AbortSignal down to fetch
  _signal?: AbortSignal;
}

export interface LLMResponse {
  success: boolean;
  content?: string;
  error?: string;
  usage?: any;
}

export interface StreamingChunk {
  chunk: string;
  done: boolean;
  isWord?: boolean;
  fullResponse?: string;
}

export abstract class BaseLLMClient {
  protected abstract baseUrl: string;
  protected abstract model: string;

  /**
   * Abstract method that subclasses must implement for their specific API
   */
  protected abstract makeRequest(request: any): Promise<any>;

  /**
   * Abstract method to convert the request to the specific format needed
   */
  protected abstract formatRequest(request: LLMRequest): any;

  /**
   * Abstract method to extract content from the specific API response
   */
  protected abstract extractContent(response: any): string;

  /**
   * Abstract method to extract usage from the specific API response
   */
  protected abstract extractUsage(response: any): any;

  /**
   * Generate a non-streaming response
   */
  async generateResponse(request: LLMRequest): Promise<LLMResponse> {
    try {
      const formattedRequest = this.formatRequest(request);
      const response = await this.makeRequest(formattedRequest);
      
      return {
        success: true,
        content: this.extractContent(response),
        usage: this.extractUsage(response)
      };
    } catch (error) {
      console.error(`${this.constructor.name} generation failed:`, error);
      return { success: false, error: String(error) };
    }
  }

  /**
   * Generate a streaming response with word-by-word streaming
   */
  async generateStreamingResponse(request: LLMRequest, sender?: any): Promise<LLMResponse> {
    try {
      const formattedRequest = this.formatRequest({ ...request, stream: true });
      // Pass through abort signal if present
      if ((request as any)._signal) {
        (formattedRequest as any)._signal = (request as any)._signal;
      }
      const response = await this.makeRequest(formattedRequest);
      
      return await this.handleStreamingResponse(response, sender);
    } catch (error) {
      console.error(`${this.constructor.name} streaming generation failed:`, error);
      return { success: false, error: String(error) };
    }
  }

  /**
   * Shared streaming response handler
   */
  protected async handleStreamingResponse(response: any, sender?: any): Promise<LLMResponse> {
    if (!response.body) {
      throw new Error('No response body for streaming');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let fullResponse = '';
    let invalidJsonCount = 0;
    const maxInvalidJson = 10;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      const chunk = decoder.decode(value);
      const lines = this.parseStreamingLines(chunk);

      for (const line of lines) {
        try {
          const data = this.parseStreamingData(line);
          invalidJsonCount = 0; // Reset counter on successful parse

          if (data.content) {
            fullResponse += data.content;
            
            // Stream each character immediately for smooth effect
            if (sender) {
              for (let i = 0; i < data.content.length; i++) {
                await this.sendChunk(sender, data.content[i], false);
                await new Promise(resolve => setTimeout(resolve, 2)); // 2ms delay between characters
              }
            }
          }

          if (data.done) {
            // Send done signal
            await this.sendChunk(sender, '', true, fullResponse);
            return { success: true, content: fullResponse };
          }
        } catch (e) {
          invalidJsonCount++;
          // Only log every 5th invalid JSON to reduce spam
          if (invalidJsonCount % 5 === 0) {
            console.warn(`⚠️ Invalid JSON lines: ${invalidJsonCount}/${maxInvalidJson}`);
          }
          
          if (invalidJsonCount >= maxInvalidJson) {
            console.error('❌ Too many invalid JSON lines, ending stream');
            break;
          }
        }
      }
    }

    // Send final chunk if we have content
    if (fullResponse && sender) {
      await this.sendChunk(sender, '', true, fullResponse);
    }

    return { success: true, content: fullResponse };
  }

  /**
   * Parse streaming lines from chunk (to be overridden by subclasses)
   */
  protected parseStreamingLines(chunk: string): string[] {
    return chunk.split('\n').filter(line => line.trim());
  }

  /**
   * Parse streaming data from line (to be overridden by subclasses)
   */
  protected parseStreamingData(line: string): { content?: string; done?: boolean } {
    const data = JSON.parse(line);
    return {
      content: data.response || data.choices?.[0]?.delta?.content,
      done: data.done || data.choices?.[0]?.finish_reason === 'stop'
    };
  }


  /**
   * Send a chunk to the sender
   */
  private async sendChunk(sender: any, chunk: string, done: boolean, fullResponse?: string): Promise<void> {
    if (sender && typeof sender.send === 'function') {
      sender.send('llm-stream-chunk', { 
        chunk, 
        done, 
        isWord: !done,
        fullResponse 
      });
    }
  }
}
