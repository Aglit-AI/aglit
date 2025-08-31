import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { AVAILABLE_MODELS, getModelsForProvider, getDefaultModelForProvider } from '../config/models';

export interface ModelProvider {
  id: string;
  name: string;
  enabled: boolean;
  apiKey?: string;
  endpoint?: string;
  models: ModelInfo[];
}

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  description?: string;
  pricing?: {
    input: string;
    output: string;
  };
  contextWindow?: number;
}

export interface ModelConfig {
  providers: ModelProvider[];
  selectedProvider: string | null;
  selectedModel: string | null;
}

interface ModelState {
  config: ModelConfig;
  setProvider: (providerId: string, enabled: boolean, apiKey?: string, endpoint?: string) => void;
  setSelectedModel: (providerId: string, modelId: string) => void;
  getAvailableModels: () => ModelInfo[];
  getEnabledProviders: () => ModelProvider[];
  getCurrentModel: () => { provider: ModelProvider; model: ModelInfo } | null;
}

const defaultProviders: ModelProvider[] = [
  {
    id: 'ollama',
    name: 'Ollama (Local)',
    enabled: true,
    endpoint: 'http://localhost:11434',
    models: AVAILABLE_MODELS.map(model => ({
      id: model.id,
      name: model.name,
      provider: model.provider,
      description: model.description,
      contextWindow: model.maxTokens
    }))
  }
];

export const useModelStore = create<ModelState>()(
  persist(
    (set, get) => ({
      config: {
        providers: defaultProviders,
        selectedProvider: 'ollama',
        selectedModel: 'llama3.1:8b-instruct-q4_0'
      },
      
      setProvider: (providerId: string, enabled: boolean, apiKey?: string, endpoint?: string) => {
        set(state => ({
          config: {
            ...state.config,
            providers: state.config.providers.map(provider =>
              provider.id === providerId
                ? { ...provider, enabled, apiKey, endpoint }
                : provider
            )
          }
        }));
      },
      
      setSelectedModel: (providerId: string, modelId: string) => {
        set(state => ({
          config: {
            ...state.config,
            selectedProvider: providerId,
            selectedModel: modelId
          }
        }));
      },
      
      getAvailableModels: () => {
        const { providers } = get().config;
        return providers
          .filter(provider => provider.enabled)
          .flatMap(provider => provider.models);
      },
      
      getEnabledProviders: () => {
        const { providers } = get().config;
        return providers.filter(provider => provider.enabled);
      },
      
      getCurrentModel: () => {
        const { config } = get();
        if (!config.selectedProvider || !config.selectedModel) return null;
        
        const provider = config.providers.find(p => p.id === config.selectedProvider);
        if (!provider) return null;
        
        const model = provider.models.find(m => m.id === config.selectedModel);
        if (!model) return null;
        
        return { provider, model };
      }
    }),
    {
      name: 'model-store'
    }
  )
);