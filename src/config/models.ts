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
  // Ollama-specific parameters for local models
  ollamaParams?: {
    temperature?: number;
    num_predict?: number;
    num_ctx?: number;
    num_thread?: number;
    top_k?: number;
    top_p?: number;
    repeat_penalty?: number;
    seed?: number;
    tfs_z?: number;
    typical_p?: number;
    mirostat?: number;
    mirostat_eta?: number;
    mirostat_tau?: number;
  };
}

export const AVAILABLE_MODELS: Model[] = [
  // LLaMA 3.1 8B - Excellent for tool calling and reasoning
  {
    id: 'llama3.1:8b',
    name: 'LLaMA 3.1 8B',
    provider: 'ollama',
    company: 'Meta',
    description: 'Meta LLaMA 3.1 8B model with excellent tool calling and instruction following',
    maxTokens: 131072, // 128K context window
    metadata: {
      type: 'local',
      source: 'ollama',
      version: '3.1',
      architecture: 'LLaMA',
      parameters: '8B',
      features: ['tools', 'function-calling', 'reasoning', 'code']
    },
    ollamaParams: {
      temperature: 0.7,
      num_predict: 512,        // Balanced response length
      num_ctx: 8192,           // Medium context window
      num_thread: -1,          // Use all CPU threads
      top_k: 40,               // Balanced sampling
      top_p: 0.9,              // Good token diversity
      repeat_penalty: 1.1,     // Standard repetition penalty
      seed: -1,                // Random seed for variety
      tfs_z: 1.0,             // Tail-free sampling
      typical_p: 1.0,          // Typical sampling
      mirostat: 0,             // Disable mirostat for speed
      mirostat_eta: 0.1,       
      mirostat_tau: 5.0
    }
  },
  // LLaMA 3.1 8B Quantized versions for speed
  {
    id: 'llama3.1:8b-instruct-q4_0',
    name: 'LLaMA 3.1 8B Q4 (Fastest)',
    provider: 'ollama',
    company: 'Meta',
    description: 'Meta LLaMA 3.1 8B with Q4 quantization - fastest inference speed',
    maxTokens: 131072,
    metadata: {
      type: 'local',
      source: 'ollama',
      version: '3.1',
      architecture: 'LLaMA',
      parameters: '8B',
      features: ['tools', 'function-calling', 'fast-inference']
    },
    ollamaParams: {
      temperature: 0.7,
      num_predict: 256,        // Very short responses for speed
      num_ctx: 2048,           // Small context window for speed
      num_thread: -1,          // Use all CPU threads
      top_k: 20,               // Very narrow sampling for speed
      top_p: 0.8,              // Focus on high-probability tokens
      repeat_penalty: 1.05,    // Minimal repetition penalty
      seed: -1,                // Random seed for variety
      tfs_z: 1.0,             // Tail-free sampling
      typical_p: 1.0,          // Typical sampling
      mirostat: 0,             // Disable mirostat for speed
      mirostat_eta: 0.1,       
      mirostat_tau: 5.0
    }
  },
  // Gemma3 4B IT Quantized - Optimized for tool use
  {
    id: 'gemma3:4b-it-qat',
    name: 'Gemma 3 4B IT (Quantized)',
    provider: 'ollama',
    company: 'Google',
    description: 'Google Gemma3 4B Instruction Tuned (quantized) - optimized for tool use',
    maxTokens: 8192, // 8K context window
    metadata: {
      type: 'local',
      source: 'ollama',
      version: '3',
      architecture: 'Gemma',
      parameters: '4B',
      features: ['tools', 'function-calling', 'fast-inference']
    },
    ollamaParams: {
      temperature: 0.7,
      num_predict: 384,        // Short responses for tool-focused tasks
      num_ctx: 4096,           // Small context for speed
      num_thread: -1,          // Use all CPU threads
      top_k: 30,               // Narrow sampling for consistency
      top_p: 0.85,             // Focus on high-probability tokens
      repeat_penalty: 1.08,    // Light repetition penalty
      seed: -1,                // Random seed for variety
      tfs_z: 1.0,             // Tail-free sampling
      typical_p: 1.0,          // Typical sampling
      mirostat: 0,             // Disable mirostat for speed
      mirostat_eta: 0.1,       
      mirostat_tau: 5.0
    }
  },
  // Gemma3 4B Base - General purpose
  {
    id: 'gemma3:8b',
    name: 'Gemma 3 8B',
    provider: 'ollama',
    company: 'Google',
    description: 'Google Gemma3 8B base model - general purpose with better reasoning',
    maxTokens: 8192, // 8K context window
    metadata: {
      type: 'local',
      source: 'ollama',
      version: '3',
      architecture: 'Gemma',
      parameters: '8B',
      features: ['general-purpose', 'reasoning']
    },
    ollamaParams: {
      temperature: 0.7,
      num_predict: 512,        // Balanced response length
      num_ctx: 6144,           // Medium context window
      num_thread: -1,          // Use all CPU threads
      top_k: 40,               // Balanced sampling
      top_p: 0.9,              // Good token diversity
      repeat_penalty: 1.1,     // Standard repetition penalty
      seed: -1,                // Random seed for variety
      tfs_z: 1.0,             // Tail-free sampling
      typical_p: 1.0,          // Typical sampling
      mirostat: 0,             // Disable mirostat for speed
      mirostat_eta: 0.1,       
      mirostat_tau: 5.0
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
  // Default to LLaMA 3.1 8B for best performance
  if (provider === 'ollama') {
    return 'llama3.1:8b';
  }
  return 'llama3.1:8b';
}

export function getModelById(id: string): Model | undefined {
  return AVAILABLE_MODELS.find(model => model.id === id);
}
