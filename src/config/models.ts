export interface Model {
  id: string;
  name: string;
  provider: 'openai' | 'anthropic' | 'ollama';
  company: string;
  description?: string;
  maxTokens?: number;
  pricing?: {
    input: string;
    output: string;
  };
  metadata: {
    type: 'local' | 'api';
    source: 'ollama' | 'openai' | 'anthropic';
    version?: string;
    architecture?: string;
    parameters?: string;
    features?: string[];
  };
}

export const AVAILABLE_MODELS: Model[] = [
  // Only the tool-enabled Gemma3 model
  {
    id: 'gemma3:4b-it-qat',
    name: 'Gemma 3 4B IT (Quantized)',
    provider: 'ollama',
    company: 'Google',
    description: 'Tool-enabled Gemma3 model with native tool calling support',
    maxTokens: 131072, // 128K context window
    metadata: {
      type: 'local',
      source: 'ollama',
      version: '3',
      architecture: 'Gemma',
      parameters: '4B',
      features: ['tools', 'function-calling']
    }
  }
];

export function getModelsForProvider(provider: 'openai' | 'anthropic' | 'ollama'): Model[] {
  // Only return models for ollama, and only the tool-enabled one
  if (provider === 'ollama') {
    return AVAILABLE_MODELS;
  }
  return [];
}

export function getDefaultModelForProvider(provider: 'openai' | 'anthropic' | 'ollama'): string {
  // Always return the tool-enabled Gemma3 model
  return 'gemma3:4b-it-qat';
}

export function getModelById(id: string): Model | undefined {
  return AVAILABLE_MODELS.find(model => model.id === id);
}
