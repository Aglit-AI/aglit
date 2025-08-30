import { create } from 'zustand';
import { persist } from 'zustand/middleware';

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
    id: 'openai',
    name: 'OpenAI',
    enabled: false,
    models: [
      { id: 'gpt-4o', name: 'GPT-4o', provider: 'openai', description: 'Most capable model', pricing: { input: '$5.00/M', output: '$15.00/M' }, contextWindow: 128000 },
      { id: 'gpt-4o-mini', name: 'GPT-4o Mini', provider: 'openai', description: 'Affordable and intelligent', pricing: { input: '$0.15/M', output: '$0.60/M' }, contextWindow: 128000 },
      { id: 'gpt-4-turbo', name: 'GPT-4 Turbo', provider: 'openai', description: 'Previous flagship model', pricing: { input: '$10.00/M', output: '$30.00/M' }, contextWindow: 128000 },
      { id: 'gpt-3.5-turbo', name: 'GPT-3.5 Turbo', provider: 'openai', description: 'Fast and cost-effective', pricing: { input: '$0.50/M', output: '$1.50/M' }, contextWindow: 16385 }
    ]
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    enabled: false,
    models: [
      { id: 'claude-3-5-sonnet-20241022', name: 'Claude 3.5 Sonnet', provider: 'anthropic', description: 'Latest and most capable', pricing: { input: '$3.00/M', output: '$15.00/M' }, contextWindow: 200000 },
      { id: 'claude-3-5-haiku-20241022', name: 'Claude 3.5 Haiku', provider: 'anthropic', description: 'Fast and affordable', pricing: { input: '$0.80/M', output: '$4.00/M' }, contextWindow: 200000 },
      { id: 'claude-3-opus-20240229', name: 'Claude 3 Opus', provider: 'anthropic', description: 'Most capable for complex tasks', pricing: { input: '$15.00/M', output: '$75.00/M' }, contextWindow: 200000 }
    ]
  },
  {
    id: 'google',
    name: 'Google Gemini',
    enabled: false,
    models: [
      { id: 'gemini-1.5-pro', name: 'Gemini 1.5 Pro', provider: 'google', description: 'Best performance', pricing: { input: '$1.25/M', output: '$5.00/M' }, contextWindow: 2000000 },
      { id: 'gemini-1.5-flash', name: 'Gemini 1.5 Flash', provider: 'google', description: 'Fast and efficient', pricing: { input: '$0.075/M', output: '$0.30/M' }, contextWindow: 1000000 },
      { id: 'gemini-1.0-pro', name: 'Gemini 1.0 Pro', provider: 'google', description: 'Balanced performance', pricing: { input: '$0.50/M', output: '$1.50/M' }, contextWindow: 30720 }
    ]
  },
  {
    id: 'xai',
    name: 'xAI (Grok)',
    enabled: false,
    models: [
      { id: 'grok-beta', name: 'Grok Beta', provider: 'xai', description: 'Real-time information access', pricing: { input: '$5.00/M', output: '$15.00/M' }, contextWindow: 131072 },
      { id: 'grok-vision-beta', name: 'Grok Vision Beta', provider: 'xai', description: 'Multimodal capabilities', pricing: { input: '$5.00/M', output: '$15.00/M' }, contextWindow: 8192 }
    ]
  },
  {
    id: 'ollama',
    name: 'Ollama (Local)',
    enabled: true,
    endpoint: 'http://localhost:11434',
    models: [
      { id: 'gemma3:4b', name: 'Gemma 3 4B', provider: 'ollama', description: 'Recommended default model' },
      { id: 'llama3.2:8b', name: 'Llama 3.2 8B', provider: 'ollama', description: 'Balanced performance and speed' },
      { id: 'llama3.2:3b', name: 'Llama 3.2 3B', provider: 'ollama', description: 'Smaller, faster model' },
      { id: 'gemma2:9b', name: 'Gemma 2 9B', provider: 'ollama', description: 'Google\'s efficient model' },
      { id: 'mistral:7b', name: 'Mistral 7B', provider: 'ollama', description: 'High-quality open model' },
      { id: 'codellama:7b', name: 'Code Llama 7B', provider: 'ollama', description: 'Specialized for coding' }
    ]
  }
];

export const useModelStore = create<ModelState>()(
  persist(
    (set, get) => ({
      config: {
        providers: defaultProviders,
        selectedProvider: 'ollama',
        selectedModel: 'gemma3:4b'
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