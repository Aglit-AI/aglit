import { Model, AVAILABLE_MODELS } from '../config/models';

export interface AvailableModel {
  id: string;
  name: string;
  provider: 'openai' | 'anthropic' | 'ollama';
  company: string;
  available: boolean;
  localModel?: boolean;
  metadata: {
    type: 'local' | 'api';
    source: 'ollama' | 'openai' | 'anthropic';
    version?: string;
    architecture?: string;
    parameters?: string;
    size?: string;
    modified?: string;
    digest?: string;
  };
}



export async function getAvailableModels(): Promise<AvailableModel[]> {
  // Convert hardcoded models to AvailableModel format
  return AVAILABLE_MODELS.map(model => ({
    id: model.id,
    name: model.name,
    provider: model.provider,
    company: model.company,
    description: model.description,
    maxTokens: model.maxTokens,
    pricing: model.pricing,
    available: true,
    localModel: model.metadata.type === 'local',
    metadata: {
      ...model.metadata,
      size: model.metadata.type === 'local' ? 'Unknown' : undefined,
      modified: model.metadata.type === 'local' ? 'Unknown' : undefined,
      digest: model.metadata.type === 'local' ? 'Unknown' : undefined
    }
  }));
}



export function getBestAvailableProvider(): 'openai' | 'anthropic' | 'ollama' {
  if (process.env.OPENAI_API_KEY) {
    return 'openai';
  }
  if (process.env.ANTHROPIC_API_KEY) {
    return 'anthropic';
  }
  return 'ollama';
}

export function getDefaultModelForProvider(provider: 'openai' | 'anthropic' | 'ollama'): string {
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
