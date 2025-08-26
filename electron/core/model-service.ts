import { singleton } from 'tsyringe';

export interface OllamaModelInfo {
  name: string;
  model: string;
  modified_at: string;
  size: number;
  digest: string;
  details: {
    format: string;
    family: string;
    families: string[] | null;
    parameter_size: string;
    quantization_level: string;
  };
}

export interface OllamaModelsResponse {
  models: OllamaModelInfo[];
}

export interface OpenAIModelInfo {
  id: string;
  object: string;
  created: number;
  owned_by: string;
  permission: unknown[];
  root: string;
  parent: string | null;
}

export interface AnthropicModelInfo {
  id: string;
  name: string;
  type: string;
  created_at: string;
  updated_at: string;
}

export interface ModelMetadata {
  type: 'local' | 'api';
  source: string;
  version: string;
  architecture: string;
  parameters: string;
}

export interface Model {
  id: string;
  name: string;
  provider: 'openai' | 'anthropic' | 'ollama';
  company: string;
  description: string;
  maxTokens?: number;
  pricing?: {
    input: string;
    output: string;
  };
  metadata: ModelMetadata;
}

@singleton()
export class ModelService {
  async fetchOllamaModels(): Promise<Model[]> {
    try {
      const response = await fetch('http://localhost:11434/api/tags');
      if (!response.ok) {
        throw new Error(`Ollama API error: ${response.status}`);
      }
      
      const data: OllamaModelsResponse = await response.json();
      
      return data.models.map(model => ({
        id: model.name,
        name: this.formatModelName(model.name),
        provider: 'ollama' as const,
        company: this.detectCompanyFromModelName(model.name),
        description: this.generateDescription(model),
        maxTokens: 8192, // Default for local models
        metadata: {
          type: 'local',
          source: 'ollama',
          version: this.extractVersion(model.name),
          architecture: this.detectArchitecture(model.name),
          parameters: this.extractParameters(model.name, model.details.parameter_size)
        }
      }));
    } catch (error) {
      console.warn('Failed to fetch Ollama models:', error);
      return [];
    }
  }

  async fetchOpenAIModels(apiKey: string): Promise<Model[]> {
    try {
      const response = await fetch('https://api.openai.com/v1/models', {
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        }
      });
      
      if (!response.ok) {
        throw new Error(`OpenAI API error: ${response.status}`);
      }
      
      const data = await response.json();
      const models: OpenAIModelInfo[] = data.data || [];
      
      return models
        .filter(model => model.id.startsWith('gpt-') || model.id.startsWith('text-'))
        .map(model => ({
          id: model.id,
          name: this.formatOpenAIName(model.id),
          provider: 'openai' as const,
          company: 'OpenAI',
          description: this.getOpenAIDescription(model.id),
          maxTokens: this.getOpenAIMaxTokens(model.id),
          pricing: this.getOpenAIPricing(model.id),
          metadata: {
            type: 'api',
            source: 'openai',
            version: this.extractOpenAIVersion(model.id),
            architecture: 'GPT',
            parameters: this.getOpenAIParameters(model.id)
          }
        }));
    } catch (error) {
      console.warn('Failed to fetch OpenAI models:', error);
      return [];
    }
  }

  async fetchAnthropicModels(apiKey: string): Promise<Model[]> {
    try {
      const response = await fetch('https://api.anthropic.com/v1/models', {
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          'Content-Type': 'application/json'
        }
      });
      
      if (!response.ok) {
        throw new Error(`Anthropic API error: ${response.status}`);
      }
      
      const data = await response.json();
      const models: AnthropicModelInfo[] = data.data || [];
      
      return models
        .filter(model => model.id.startsWith('claude-'))
        .map(model => ({
          id: model.id,
          name: this.formatAnthropicName(model.id),
          provider: 'anthropic' as const,
          company: 'Anthropic',
          description: this.getAnthropicDescription(model.id),
          maxTokens: this.getAnthropicMaxTokens(model.id),
          pricing: this.getAnthropicPricing(model.id),
          metadata: {
            type: 'api',
            source: 'anthropic',
            version: this.extractAnthropicVersion(model.id),
            architecture: 'Claude',
            parameters: this.getAnthropicParameters(model.id)
          }
        }));
    } catch (error) {
      console.warn('Failed to fetch Anthropic models:', error);
      return [];
    }
  }

  async checkOllamaStatus(): Promise<boolean> {
    try {
      const response = await fetch('http://localhost:11434/api/tags');
      return response.ok;
    } catch {
      return false;
    }
  }

  private formatModelName(name: string): string {
    // Convert "gemma3:270m" to "Gemma 3 270M"
    return name
      .replace(/^(\w+)(\d+):(\d+)(\w+)$/, '$1 $2 $3$4')
      .replace(/^(\w+)(\d+):(\d+)$/, '$1 $2 $3')
      .replace(/\b\w/g, l => l.toUpperCase());
  }

  private detectCompanyFromModelName(name: string): string {
    if (name.startsWith('gemma')) return 'Google';
    if (name.startsWith('llama')) return 'Meta';
    if (name.startsWith('mistral')) return 'Mistral AI';
    if (name.startsWith('codellama')) return 'Meta';
    return 'Unknown';
  }

  private generateDescription(model: OllamaModelInfo): string {
    const size = this.formatBytes(model.size);
    const params = model.details.parameter_size;
    return `${params} parameter model (${size})`;
  }

  private extractVersion(name: string): string {
    const match = name.match(/(\d+(?:\.\d+)?)/);
    return match ? match[1] : 'Unknown';
  }

  private detectArchitecture(name: string): string {
    if (name.startsWith('gemma')) return 'Gemma';
    if (name.startsWith('llama')) return 'Llama';
    if (name.startsWith('mistral')) return 'Mistral';
    return 'Unknown';
  }

  private extractParameters(name: string, paramSize?: string): string {
    if (paramSize) return paramSize;
    const match = name.match(/:(\d+)(\w+)$/);
    return match ? `${match[1]}${match[2]}` : 'Unknown';
  }

  private formatBytes(bytes: number): string {
    const sizes = ['B', 'KB', 'MB', 'GB'];
    if (bytes === 0) return '0 B';
    const i = Math.floor(Math.log(bytes) / Math.log(1024));
    return Math.round(bytes / Math.pow(1024, i) * 100) / 100 + ' ' + sizes[i];
  }

  private formatOpenAIName(id: string): string {
    return id.replace(/-/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
  }

  private getOpenAIDescription(id: string): string {
    const descriptions: Record<string, string> = {
      'gpt-4o': 'Most capable GPT-4 model',
      'gpt-4o-mini': 'Fast and efficient GPT-4 model',
      'gpt-4-turbo': 'Previous generation, still powerful',
      'gpt-3.5-turbo': 'Fast and cost-effective'
    };
    return descriptions[id] || 'OpenAI model';
  }

  private getOpenAIMaxTokens(id: string): number {
    const tokens: Record<string, number> = {
      'gpt-4o': 128000,
      'gpt-4o-mini': 128000,
      'gpt-4-turbo': 128000,
      'gpt-3.5-turbo': 16385
    };
    return tokens[id] || 4096;
  }

  private getOpenAIPricing(id: string) {
    const pricing: Record<string, { input: string; output: string }> = {
      'gpt-4o': { input: '$5.00 / 1M tokens', output: '$15.00 / 1M tokens' },
      'gpt-4o-mini': { input: '$0.15 / 1M tokens', output: '$0.60 / 1M tokens' },
      'gpt-4-turbo': { input: '$10.00 / 1M tokens', output: '$30.00 / 1M tokens' },
      'gpt-3.5-turbo': { input: '$0.50 / 1M tokens', output: '$1.50 / 1M tokens' }
    };
    return pricing[id];
  }

  private extractOpenAIVersion(id: string): string {
    const match = id.match(/gpt-(\d+(?:\.\d+)?)/);
    return match ? match[1] : 'Unknown';
  }

  private getOpenAIParameters(id: string): string {
    const params: Record<string, string> = {
      'gpt-4o': 'Unknown',
      'gpt-4o-mini': 'Unknown',
      'gpt-4-turbo': 'Unknown',
      'gpt-3.5-turbo': 'Unknown'
    };
    return params[id] || 'Unknown';
  }

  private formatAnthropicName(id: string): string {
    return id.replace(/-/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
  }

  private getAnthropicDescription(id: string): string {
    const descriptions: Record<string, string> = {
      'claude-3-5-sonnet': 'Most capable Claude model',
      'claude-3-5-haiku': 'Fast and efficient',
      'claude-3-opus': 'Previous generation, still powerful'
    };
    return descriptions[id] || 'Anthropic model';
  }

  private getAnthropicMaxTokens(id: string): number {
    return 200000; // All Claude models have 200k context
  }

  private getAnthropicPricing(id: string) {
    const pricing: Record<string, { input: string; output: string }> = {
      'claude-3-5-sonnet': { input: '$3.00 / 1M tokens', output: '$15.00 / 1M tokens' },
      'claude-3-5-haiku': { input: '$0.25 / 1M tokens', output: '$1.25 / 1M tokens' },
      'claude-3-opus': { input: '$15.00 / 1M tokens', output: '$75.00 / 1M tokens' }
    };
    return pricing[id];
  }

  private extractAnthropicVersion(id: string): string {
    const match = id.match(/claude-(\d+(?:\.\d+)?)/);
    return match ? match[1] : 'Unknown';
  }

  private getAnthropicParameters(id: string): string {
    return 'Unknown';
  }
}
