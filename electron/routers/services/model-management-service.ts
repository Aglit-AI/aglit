interface OllamaOptions {
  temperature?: number;
  top_p?: number;
  top_k?: number;
  keep_alive?: string;
  num_predict?: number;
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
    id: 'qwen3:4b-instruct',
    name: 'Qwen 3 4B Instruct',
    endpoint: 'http://localhost:11434',
    apiType: 'ollama',
    options: {
      temperature: 0.1,
      keep_alive: '-1', // Keep model loaded indefinitely for consistent performance
      num_predict: 8192, // Large response size for complex tool outputs and descriptions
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
    // TODO: Add database integration for custom model lookup
    return null;
  }

  async getAllModels(): Promise<ModelConfig[]> {
    // For now, just return default models
    // TODO: Add database integration to include custom models
    return DEFAULT_MODELS;
  }

  getDefaultModelId(): string {
    return 'qwen3:4b-instruct';
  }
}
