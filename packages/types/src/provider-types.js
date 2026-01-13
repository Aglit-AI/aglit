'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.PROVIDER_LOGO_FILES =
  exports.AVATAR_SCENES =
  exports.AVATAR_MODELS =
  exports.DEFAULT_NEW_AGENT_VOICE_ID =
  exports.DEFAULT_NEW_AGENT_AVATAR_ID =
  exports.ROOT_AGENT_AVATAR_ID =
  exports.STT_MODELS =
  exports.TTS_MODELS =
  exports.PROVIDER_MODELS =
    void 0;
exports.getTTSModels = getTTSModels;
exports.getDefaultTTSModel = getDefaultTTSModel;
exports.getSTTModels = getSTTModels;
exports.getDefaultSTTModel = getDefaultSTTModel;
exports.getAvatarModel = getAvatarModel;
exports.getDefaultAvatarModel = getDefaultAvatarModel;
exports.getAvatarForNewAgent = getAvatarForNewAgent;
exports.getAvatarScene = getAvatarScene;
exports.getDefaultAvatarScene = getDefaultAvatarScene;
exports.getProviderModels = getProviderModels;
exports.getDefaultModel = getDefaultModel;
exports.getVisionModels = getVisionModels;
exports.getDefaultVisionModel = getDefaultVisionModel;
exports.getProviderLogoFile = getProviderLogoFile;
exports.normalizeProviderInput = normalizeProviderInput;
exports.providerDisplayLabel = providerDisplayLabel;
exports.normalizeSessionProvider = normalizeSessionProvider;
/**
 * Supported models for each provider.
 * Models marked with supportsVision: true can be used for vision tasks.
 */
exports.PROVIDER_MODELS = {
  claude: [
    { id: 'claude-opus-4-5', name: 'claude-opus-4-5', supportsVision: true },
    { id: 'claude-sonnet-4-5', name: 'claude-sonnet-4-5', supportsVision: true, isDefault: true },
    { id: 'claude-haiku-4-5', name: 'claude-haiku-4-5', supportsVision: true },
  ],
  codex: [
    {
      id: 'gpt-5.2-codex',
      name: 'gpt-5.2-codex',
      supportsVision: true,
      isDefault: true,
      isDefaultVision: true,
    },
    { id: 'gpt-5.1-codex-max', name: 'gpt-5.1-codex-max', supportsVision: true },
    { id: 'gpt-5.1-codex', name: 'gpt-5.1-codex', supportsVision: true },
    { id: 'gpt-5.1-codex-mini', name: 'gpt-5.1-codex-mini', supportsVision: true },
    { id: 'gpt-5.1', name: 'gpt-5.1', supportsVision: true },
  ],
  gemini: [
    // { id: 'gemini-3-pro', name: 'gemini-3-pro', supportsVision: true, isDefault: true, },
    { id: 'gemini-2.5-pro', name: 'gemini-2.5-pro', supportsVision: true, isDefault: true },
    {
      id: 'gemini-2.5-flash',
      name: 'gemini-2.5-flash',
      supportsVision: true,
      isDefaultVision: true,
    },
    { id: 'gemini-2.5-flash-lite', name: 'gemini-2.5-flash-lite', supportsVision: true },
  ],
  qwen: [
    { id: 'coder-model', name: 'coder-model', supportsVision: false, isDefault: true },
    { id: 'vision-model', name: 'vision-model', supportsVision: true },
  ],
  ollama: [
    { id: 'qwen3:4b-instruct', name: 'Qwen3 4B Instruct', supportsVision: false, isDefault: true },
    { id: 'llama3.3:latest', name: 'Llama 3.3', supportsVision: false },
    { id: 'llama3.2-vision:11b', name: 'Llama 3.2 Vision 11B', supportsVision: true },
    { id: 'mistral:latest', name: 'Mistral', supportsVision: false },
  ],
  mock: [{ id: 'mock-model', name: 'mock-model', supportsVision: true, isDefault: true }],
  custom: [], // Custom endpoints define their own models
};
exports.TTS_MODELS = {
  kokoro: [
    {
      id: 'kokoro-v1.0',
      name: 'Kokoro v1.0',
      voices: ['af_heart', 'af_bella', 'af_nicole', 'af_sarah', 'am_adam', 'am_michael'],
      isDefault: true,
    },
  ],
};
function getTTSModels(provider) {
  if (provider === 'custom') return [];
  return exports.TTS_MODELS[provider] ?? [];
}
function getDefaultTTSModel(provider) {
  const models = getTTSModels(provider);
  return models.find(m => m.isDefault) ?? models[0];
}
exports.STT_MODELS = {
  whisper: [
    { id: 'base', name: 'Whisper Base', isDefault: true },
    { id: 'small', name: 'Whisper Small' },
    { id: 'medium', name: 'Whisper Medium' },
    { id: 'large-v3', name: 'Whisper Large v3' },
  ],
};
function getSTTModels(provider) {
  if (provider === 'custom') return [];
  return exports.STT_MODELS[provider] ?? [];
}
function getDefaultSTTModel(provider) {
  const models = getSTTModels(provider);
  return models.find(m => m.isDefault) ?? models[0];
}
// =============================================================================
// Avatar Constants
// =============================================================================
/** Avatar ID used by the root agent */
exports.ROOT_AGENT_AVATAR_ID = 'aglit';
/** Default avatar ID for new agents */
exports.DEFAULT_NEW_AGENT_AVATAR_ID = 'avatar-sample-a';
/** Default TTS voice ID for new agents */
exports.DEFAULT_NEW_AGENT_VOICE_ID = 'af_bella';
exports.AVATAR_MODELS = [
  {
    id: 'aglit',
    name: 'Aglit',
    path: '/models/aglit.vrm',
    isDefault: false, // Root agent uses this, but not default for new agents
    description:
      'Primary Aglit assistant avatar with blue hair and white sweater. Professional and friendly appearance.',
    category: 'system',
  },
  // VRoid AvatarSample_A - CC0 licensed
  // Source: https://github.com/madjin/vrm-samples/tree/master/vroid/stable
  {
    id: 'avatar-sample-a',
    name: 'Assistant (Female)',
    path: '/models/AvatarSample_A.vrm',
    isDefault: true, // Default for new agents
    description:
      'A friendly female avatar with casual clothing. Clean anime style suitable for any assistant.',
    category: 'system',
  },
  // VRoid AvatarSample_C - CC0 licensed
  // Source: https://github.com/madjin/vrm-samples/tree/master/vroid/stable
  {
    id: 'avatar-sample-c',
    name: 'Assistant (Male)',
    path: '/models/AvatarSample_C.vrm',
    description:
      'A friendly male avatar with casual clothing. Clean anime style suitable for any assistant.',
    category: 'system',
  },
  // Modified AvatarSample_C with long hair - programmatically generated
  {
    id: 'avatar-sample-c-longhair',
    name: 'Assistant (Male, Long Hair)',
    path: '/models/AvatarSample_C_longhair.vrm',
    description:
      'Male avatar with long flowing hair extending to waist. Experimental LLM-generated modification.',
    category: 'system',
  },
];
exports.AVATAR_SCENES = [{ id: 'office-anime', name: 'Office (Anime)', isDefault: true }];
function getAvatarModel(id) {
  if (!id) return exports.AVATAR_MODELS.find(m => m.isDefault);
  return exports.AVATAR_MODELS.find(m => m.id === id);
}
function getDefaultAvatarModel() {
  return exports.AVATAR_MODELS.find(m => m.isDefault) ?? exports.AVATAR_MODELS[0];
}
/**
 * Get the avatar intended for new agents (not root agent)
 */
function getAvatarForNewAgent() {
  return (
    exports.AVATAR_MODELS.find(m => m.id === exports.DEFAULT_NEW_AGENT_AVATAR_ID) ??
    exports.AVATAR_MODELS.find(m => m.isDefault) ??
    exports.AVATAR_MODELS[0]
  );
}
function getAvatarScene(id) {
  if (!id) return exports.AVATAR_SCENES.find(scene => scene.isDefault);
  return exports.AVATAR_SCENES.find(scene => scene.id === id);
}
function getDefaultAvatarScene() {
  return exports.AVATAR_SCENES.find(scene => scene.isDefault) ?? exports.AVATAR_SCENES[0];
}
/**
 * Get the list of models for a provider
 */
function getProviderModels(provider) {
  if (!provider || !(provider in exports.PROVIDER_MODELS)) {
    return [];
  }
  return exports.PROVIDER_MODELS[provider];
}
/**
 * Get the default model for a provider
 */
function getDefaultModel(provider) {
  const models = getProviderModels(provider);
  return models.find(m => m.isDefault) ?? models[0];
}
/**
 * Get models that support vision for a provider
 */
function getVisionModels(provider) {
  return getProviderModels(provider).filter(m => m.supportsVision);
}
/**
 * Get the default vision model for a provider
 */
function getDefaultVisionModel(provider) {
  const visionModels = getVisionModels(provider);
  // First try to find a vision model explicitly marked as default for vision
  const explicitDefaultVision = visionModels.find(m => m.isDefaultVision);
  if (explicitDefaultVision) return explicitDefaultVision;
  // Then try to find a vision model marked as default
  const defaultVision = visionModels.find(m => m.isDefault);
  if (defaultVision) return defaultVision;
  // Otherwise, check if the provider's default model supports vision
  const defaultModel = getDefaultModel(provider);
  if (defaultModel?.supportsVision) return defaultModel;
  // Fall back to first vision model
  return visionModels[0];
}
/**
 * Map of provider to their logo asset filename.
 * Consuming apps should resolve these filenames using their own asset utilities.
 */
exports.PROVIDER_LOGO_FILES = {
  claude: 'anthropic.png',
  codex: 'chat-gpt.png',
  gemini: 'google.png',
  qwen: 'qwen.png',
  ollama: 'ollama.png',
  mock: 'logo.png',
  custom: 'logo.png', // Custom endpoints use default logo
};
/**
 * Get the logo filename for a provider
 */
function getProviderLogoFile(provider) {
  if (!provider || !(provider in exports.PROVIDER_LOGO_FILES)) {
    return exports.PROVIDER_LOGO_FILES.mock;
  }
  return exports.PROVIDER_LOGO_FILES[provider];
}
function normalizeProviderInput(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'claude' || lower === 'anthropic') {
    return 'claude';
  }
  if (lower === 'codex' || lower === 'openai') {
    return 'codex';
  }
  if (lower === 'gemini') {
    return 'gemini';
  }
  if (lower === 'qwen' || lower === 'tongyi') {
    return 'qwen';
  }
  if (lower === 'ollama') {
    return 'ollama';
  }
  if (lower === 'mock') {
    return 'mock';
  }
  return null;
}
function providerDisplayLabel(provider) {
  if (!provider) {
    return 'Unknown';
  }
  switch (provider) {
    case 'codex':
      return 'OpenAI';
    case 'claude':
      return 'Anthropic';
    case 'gemini':
      return 'Google';
    case 'qwen':
      return 'Qwen';
    case 'ollama':
      return 'Ollama';
    case 'mock':
      return 'Mock';
    case 'custom':
      return 'Custom';
    default:
      return 'Unknown';
  }
}
function normalizeSessionProvider(value) {
  return normalizeProviderInput(value) ?? 'gemini';
}
