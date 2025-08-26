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
  };
}

export const AVAILABLE_MODELS: Model[] = [
  // OpenAI Models
  {
    id: 'gpt-4o',
    name: 'GPT-4o',
    provider: 'openai',
    company: 'OpenAI',
    description: 'Most capable model for complex tasks',
    maxTokens: 128000,
    pricing: {
      input: '$5.00 / 1M tokens',
      output: '$15.00 / 1M tokens'
    },
    metadata: {
      type: 'api',
      source: 'openai',
      version: '4o',
      architecture: 'GPT-4',
      parameters: 'Unknown'
    }
  },
  {
    id: 'gpt-4o-mini',
    name: 'GPT-4o Mini',
    provider: 'openai',
    company: 'OpenAI',
    description: 'Fast and efficient for most tasks',
    maxTokens: 128000,
    pricing: {
      input: '$0.15 / 1M tokens',
      output: '$0.60 / 1M tokens'
    },
    metadata: {
      type: 'api',
      source: 'openai',
      version: '4o-mini',
      architecture: 'GPT-4',
      parameters: 'Unknown'
    }
  },
  {
    id: 'gpt-4-turbo',
    name: 'GPT-4 Turbo',
    provider: 'openai',
    company: 'OpenAI',
    description: 'Previous generation, still powerful',
    maxTokens: 128000,
    pricing: {
      input: '$10.00 / 1M tokens',
      output: '$30.00 / 1M tokens'
    },
    metadata: {
      type: 'api',
      source: 'openai',
      version: '4-turbo',
      architecture: 'GPT-4',
      parameters: 'Unknown'
    }
  },
  {
    id: 'gpt-3.5-turbo',
    name: 'GPT-3.5 Turbo',
    provider: 'openai',
    company: 'OpenAI',
    description: 'Fast and cost-effective',
    maxTokens: 16385,
    pricing: {
      input: '$0.50 / 1M tokens',
      output: '$1.50 / 1M tokens'
    },
    metadata: {
      type: 'api',
      source: 'openai',
      version: '3.5-turbo',
      architecture: 'GPT-3.5',
      parameters: 'Unknown'
    }
  },

  // Anthropic Models
  {
    id: 'claude-3-5-sonnet',
    name: 'Claude 3.5 Sonnet',
    provider: 'anthropic',
    company: 'Anthropic',
    description: 'Most capable Claude model',
    maxTokens: 200000,
    pricing: {
      input: '$3.00 / 1M tokens',
      output: '$15.00 / 1M tokens'
    },
    metadata: {
      type: 'api',
      source: 'anthropic',
      version: '3.5-sonnet',
      architecture: 'Claude',
      parameters: 'Unknown'
    }
  },
  {
    id: 'claude-3-5-haiku',
    name: 'Claude 3.5 Haiku',
    provider: 'anthropic',
    company: 'Anthropic',
    description: 'Fast and efficient',
    maxTokens: 200000,
    pricing: {
      input: '$0.25 / 1M tokens',
      output: '$1.25 / 1M tokens'
    },
    metadata: {
      type: 'api',
      source: 'anthropic',
      version: '3.5-haiku',
      architecture: 'Claude',
      parameters: 'Unknown'
    }
  },
  {
    id: 'claude-3-opus',
    name: 'Claude 3 Opus',
    provider: 'anthropic',
    company: 'Anthropic',
    description: 'Previous generation, still powerful',
    maxTokens: 200000,
    pricing: {
      input: '$15.00 / 1M tokens',
      output: '$75.00 / 1M tokens'
    },
    metadata: {
      type: 'api',
      source: 'anthropic',
      version: '3-opus',
      architecture: 'Claude',
      parameters: 'Unknown'
    }
  },

  // Ollama Models
  {
    id: 'gemma3:270m',
    name: 'Gemma 3 270M',
    provider: 'ollama',
    company: 'Google',
    description: 'Small, fast local model',
    maxTokens: 8192,
    metadata: {
      type: 'local',
      source: 'ollama',
      version: '3',
      architecture: 'Gemma',
      parameters: '270M'
    }
  },
  {
    id: 'gemma3:2b',
    name: 'Gemma 3 2B',
    provider: 'ollama',
    company: 'Google',
    description: 'Medium local model',
    maxTokens: 8192,
    metadata: {
      type: 'local',
      source: 'ollama',
      version: '3',
      architecture: 'Gemma',
      parameters: '2B'
    }
  },
  {
    id: 'gemma3:4b',
    name: 'Gemma 3 4B',
    provider: 'ollama',
    company: 'Google',
    description: 'Large local model',
    maxTokens: 8192,
    metadata: {
      type: 'local',
      source: 'ollama',
      version: '3',
      architecture: 'Gemma',
      parameters: '4B'
    }
  },
  {
    id: 'llama3.2:3b',
    name: 'Llama 3.2 3B',
    provider: 'ollama',
    company: 'Meta',
    description: 'Meta\'s efficient local model',
    maxTokens: 8192,
    metadata: {
      type: 'local',
      source: 'ollama',
      version: '3.2',
      architecture: 'Llama',
      parameters: '3B'
    }
  },
  {
    id: 'llama3.2:8b',
    name: 'Llama 3.2 8B',
    provider: 'ollama',
    company: 'Meta',
    description: 'Meta\'s powerful local model',
    maxTokens: 8192,
    metadata: {
      type: 'local',
      source: 'ollama',
      version: '3.2',
      architecture: 'Llama',
      parameters: '8B'
    }
  }
];

export function getModelsForProvider(provider: 'openai' | 'anthropic' | 'ollama'): Model[] {
  return AVAILABLE_MODELS.filter(model => model.provider === provider);
}

export function getDefaultModelForProvider(provider: 'openai' | 'anthropic' | 'ollama'): string {
  const models = getModelsForProvider(provider);
  if (models.length === 0) {
    // Fallback defaults
    switch (provider) {
      case 'openai':
        return 'gpt-4o-mini';
      case 'anthropic':
        return 'claude-3-5-sonnet';
      case 'ollama':
        return 'gemma3:270m';
      default:
        return 'gemma3:270m';
    }
  }
  return models[0].id;
}

export function getModelById(id: string): Model | undefined {
  return AVAILABLE_MODELS.find(model => model.id === id);
}
