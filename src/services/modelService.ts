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
  // Only use Ollama with the tool-enabled model
  return 'ollama';
}

export function getDefaultModelForProvider(provider: 'openai' | 'anthropic' | 'ollama'): string {
  // Always return the tool-enabled Gemma3 model regardless of provider
  return 'gemma3:4b-it-qat';
}
