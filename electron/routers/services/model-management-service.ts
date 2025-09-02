interface OllamaOptions {
  temperature?: number;
  top_p?: number;
  top_k?: number;
  keep_alive?: string;
}

interface OpenAIOptions {
  temperature?: number;
  max_tokens?: number;
  top_p?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
}

interface AnthropicOptions {
  temperature?: number;
  max_tokens?: number;
  top_p?: number;
}

interface ModelConfig {
  id: string;
  name: string;
  endpoint: string;
  apiType: 'ollama' | 'openai' | 'anthropic';
  options?: OllamaOptions | OpenAIOptions | AnthropicOptions;
}

const DEFAULT_MODELS: ModelConfig[] = [
  {
    id: 'qwen3:latest',
    name: 'Qwen 3 Latest',
    endpoint: 'http://localhost:11434',
    apiType: 'ollama',
    options: {
      temperature: 0.7,
      keep_alive: '5m',
    },
  },
  {
    id: 'qwen2.5:7b-instruct',
    name: 'Qwen 2.5 7B Instruct',
    endpoint: 'http://localhost:11434',
    apiType: 'ollama',
    options: {
      temperature: 0.1,
      top_p: 0.8,
      top_k: 20,
      keep_alive: '5m',
    },
  },
];

export class ModelManagementService {
  private getDefaultModel(modelId: string): ModelConfig | null {
    return DEFAULT_MODELS.find(model => model.id === modelId) || null;
  }

  async getModel(modelId: string): Promise<ModelConfig | null> {
    const defaultModel = this.getDefaultModel(modelId);
    if (defaultModel) {
      return defaultModel;
    }
    // TODO: Fallback to database lookup for custom models
    return null;
  }

  async getAllModels(): Promise<ModelConfig[]> {
    // For now, just return default models
    // TODO: Include custom models from database
    return DEFAULT_MODELS;
  }

  getDefaultModelId(): string {
    return 'qwen3:latest';
  }
}
