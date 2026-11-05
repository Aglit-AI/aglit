/**
 * CustomEndpointConfig - Configure custom model provider endpoints
 *
 * Supports custom endpoints for:
 * - Chat/LLM models
 * - Vision models
 * - TTS (Text-to-Speech) models
 * - STT (Speech-to-Text) models
 *
 * Features:
 * - Endpoint URL configuration
 * - Multiple custom headers (Authorization, API keys, etc.)
 * - Dynamic model discovery via /v1/models endpoint
 * - Voice selection for TTS endpoints
 */
import { useTypedTranslation } from '@/i18n';

import { useCallback, useState } from 'react';

import {
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Globe,
  Key,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';

// =============================================================================
// Types
// =============================================================================

export type { EndpointCapability, CustomHeader, CustomEndpointModel, CustomEndpointState } from './custom-endpoint-config';
export { createCustomEndpointState } from './custom-endpoint-config';
import { createCustomEndpointState, modelCatalogUrl, readEndpointModels,
  type EndpointCapability, type CustomHeader, type CustomEndpointState } from './custom-endpoint-config';

interface CustomEndpointConfigProps {
  capability: EndpointCapability;
  state: CustomEndpointState;
  onChange: (state: CustomEndpointState) => void;
  onTest?: () => Promise<boolean>;
  className?: string;
}

// =============================================================================
// Helper Functions
// =============================================================================

function generateId(): string {
  return Math.random().toString(36).substring(2, 9);
}

function getCapabilityLabel(capability: EndpointCapability): string {
  switch (capability) {
    case 'chat':
      return 'Chat/LLM';
    case 'vision':
      return 'Vision';
    case 'tts':
      return 'Text-to-Speech';
    case 'stt':
      return 'Speech Recognition';
    case 'embedding':
      return 'Embedding';
  }
}

function getCapabilityDescription(capability: EndpointCapability): string {
  switch (capability) {
    case 'chat':
      return 'Connect to an OpenAI-compatible or custom LLM endpoint';
    case 'vision':
      return 'Connect to a vision model endpoint for image analysis';
    case 'tts':
      return 'Connect to a text-to-speech synthesis endpoint';
    case 'stt':
      return 'Connect to a speech-to-text transcription endpoint';
    case 'embedding':
      return 'Connect to an embedding generation endpoint';
  }
}

// =============================================================================
// Component
// =============================================================================

export function CustomEndpointConfig({
  capability,
  state,
  onChange,
  className = '',
}: CustomEndpointConfigProps) {
  const { t } = useTypedTranslation();
  const [manualModelId, setManualModelId] = useState('');
  const [showHeaders, setShowHeaders] = useState(state.headers.length > 0);

  // Fetch models from the endpoint
  const handleFetchModels = useCallback(async () => {
    if (!state.endpointUrl) return;

    onChange({ ...state, isLoading: true, error: null });

    try {
      // Build headers
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      for (const h of state.headers) {
        if (h.name && h.value) {
          headers[h.name] = h.value;
        }
      }

      const response = await fetch(modelCatalogUrl(state.endpointUrl), { headers });

      if (!response.ok) {
        throw new Error(`Failed to fetch models: ${response.status} ${response.statusText}`);
      }

      const catalog = await response.json();

      // Extract models for this capability
      const models = readEndpointModels(catalog, capability);

      // Find default model
      const defaultModel = models.find(m => m.isDefault) ?? models[0];

      onChange({
        ...state,
        models,
        catalogVerified: true,
        selectedModelId: defaultModel?.id ?? '',
        selectedVoiceId: capability === 'tts' ? (defaultModel?.voices?.[0]?.id ?? '') : undefined,
        providerName: state.providerName || catalog.displayName || catalog.providerId,
        isLoading: false,
        isConnected: models.length > 0,
        error: models.length === 0 ? 'No models found for this capability' : null,
      });
    } catch (err: any) {
      onChange({
        ...state,
        models: [],
        isLoading: false,
        isConnected: false,
        error: err.message,
      });
    }
  }, [state, onChange, capability]);

  // Add a new header
  const handleAddHeader = useCallback(() => {
    const newHeader: CustomHeader = {
      id: generateId(),
      name: '',
      value: '',
      isSecret: false,
    };
    onChange({
      ...state,
      headers: [...state.headers, newHeader],
    });
    setShowHeaders(true);
  }, [state, onChange]);

  // Update a header
  const handleUpdateHeader = useCallback(
    (id: string, updates: Partial<CustomHeader>) => {
      onChange({
        ...state,
        headers: state.headers.map(h => (h.id === id ? { ...h, ...updates } : h)),
      });
    },
    [state, onChange]
  );

  // Remove a header
  const handleRemoveHeader = useCallback(
    (id: string) => {
      onChange({
        ...state,
        headers: state.headers.filter(h => h.id !== id),
      });
    },
    [state, onChange]
  );

  // Add Authorization header shortcut
  const handleAddAuthHeader = useCallback(() => {
    const existing = state.headers.find(h => h.name.toLowerCase() === 'authorization');
    if (!existing) {
      const newHeader: CustomHeader = {
        id: generateId(),
        name: 'Authorization',
        value: 'Bearer ',
        isSecret: true,
      };
      onChange({
        ...state,
        headers: [...state.headers, newHeader],
      });
      setShowHeaders(true);
    }
  }, [state, onChange]);

  // Get current selected model
  const selectedModel = state.models.find(m => m.id === state.selectedModelId);
  const voices = selectedModel?.voices ?? [];

  return (
    <div className={`space-y-4 ${className}`}>
      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <h3 className="text-sm font-medium text-white flex items-center gap-2">
            <Globe size={16} className="text-purple-400" />
            Custom {getCapabilityLabel(capability)} Endpoint
          </h3>
          <p className="text-xs text-slate-400 mt-1">{getCapabilityDescription(capability)}</p>
        </div>
        {state.isConnected && state.catalogVerified !== false && <Check size={16} className="text-green-400" />}
      </div>

      <label className="block text-sm font-medium text-slate-300">
        Connection name
        <input value={state.providerName ?? ''} maxLength={100} placeholder="My model endpoint"
          onChange={event => onChange({ ...state, providerName: event.target.value })}
          className="mt-2 block w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 font-normal text-white" />
      </label>

      {/* Endpoint URL */}
      <div>
        <label className="block text-sm font-medium text-slate-300 mb-2">Endpoint URL</label>
        <div className="flex gap-2">
          <input
            type="url"
            value={state.endpointUrl}
            onChange={e => onChange({ ...state, endpointUrl: e.target.value, isConnected: false, models: [], selectedModelId: '' })}
            placeholder={t('dialogs.customEndpoint.placeholder')}
            className="flex-1 px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-white placeholder-slate-500 focus:border-purple-500 focus:outline-none focus:ring-1 focus:ring-purple-500"
          />
          <button
            onClick={handleFetchModels}
            disabled={!state.endpointUrl || state.isLoading}
            className="px-4 py-2 bg-purple-600 hover:bg-purple-500 disabled:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors flex items-center gap-2 text-white text-sm"
            title={t('dialogs.customEndpoint.connectAndFetch')}
          >
            {state.isLoading ? (
              <Loader2 size={16} className="animate-spin" />
            ) : (
              <RefreshCw size={16} />
            )}
            Connect
          </button>
        </div>
        <p className="text-xs text-slate-500 mt-1">
          Supports Model SPI and OpenAI-compatible GET /v1/models catalogs.
        </p>
      </div>

      {/* Headers Section */}
      <div className="border border-slate-700 rounded-lg overflow-hidden">
        <button
          onClick={() => setShowHeaders(!showHeaders)}
          className="w-full flex items-center justify-between px-4 py-3 bg-slate-800/50 hover:bg-slate-800 transition-colors"
        >
          <span className="flex items-center gap-2 text-sm font-medium text-slate-300">
            <Key size={16} />
            Headers & Authentication
            {state.headers.length > 0 && (
              <span className="px-2 py-0.5 bg-purple-500/20 text-purple-400 rounded text-xs">
                {state.headers.length}
              </span>
            )}
          </span>
          {showHeaders ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>

        {showHeaders && (
          <div className="p-4 space-y-3 bg-slate-900/50">
            {/* Quick add buttons */}
            <div className="flex gap-2 flex-wrap">
              <button
                onClick={handleAddAuthHeader}
                disabled={state.headers.some(h => h.name.toLowerCase() === 'authorization')}
                className="px-3 py-1.5 text-xs bg-slate-700 hover:bg-slate-600 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors flex items-center gap-1"
              >
                <Plus size={12} />
                Add Authorization
              </button>
              <button
                onClick={handleAddHeader}
                className="px-3 py-1.5 text-xs bg-slate-700 hover:bg-slate-600 rounded-lg transition-colors flex items-center gap-1"
              >
                <Plus size={12} />
                Add Custom Header
              </button>
            </div>

            {/* Header list */}
            {state.headers.length === 0 ? (
              <p className="text-xs text-slate-500 italic py-2">
                No headers configured. Add headers for authentication or custom requirements.
              </p>
            ) : (
              <div className="space-y-2">
                {state.headers.map(header => (
                  <div key={header.id} className="flex gap-2 items-start">
                    <input
                      type="text"
                      value={header.name}
                      onChange={e => handleUpdateHeader(header.id, { name: e.target.value })}
                      placeholder={t('dialogs.customEndpoint.headerName')}
                      className="w-40 px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-white placeholder-slate-500 text-sm focus:border-purple-500 focus:outline-none"
                    />
                    <input
                      type={header.isSecret ? 'password' : 'text'}
                      value={header.value}
                      onChange={e => handleUpdateHeader(header.id, { value: e.target.value })}
                      placeholder={t('dialogs.customEndpoint.headerValue')}
                      className="flex-1 px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-white placeholder-slate-500 text-sm focus:border-purple-500 focus:outline-none"
                    />
                    <button
                      onClick={() => handleUpdateHeader(header.id, { isSecret: !header.isSecret })}
                      className={`p-2 rounded-lg transition-colors ${
                        header.isSecret
                          ? 'bg-purple-500/20 text-purple-400'
                          : 'bg-slate-700 text-slate-400 hover:text-white'
                      }`}
                      title={
                        header.isSecret
                          ? t('dialogs.customEndpoint.showValue')
                          : t('dialogs.customEndpoint.hideValue')
                      }
                    >
                      <Key size={16} />
                    </button>
                    <button
                      onClick={() => handleRemoveHeader(header.id)}
                      className="p-2 bg-slate-700 hover:bg-red-500/20 text-slate-400 hover:text-red-400 rounded-lg transition-colors"
                      title={t('dialogs.customEndpoint.removeHeader')}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Error message */}
      {state.error && (
        <div className="p-3 bg-red-500/10 border border-red-500/30 rounded-lg text-red-400 text-sm flex items-start gap-2">
          <X size={16} className="flex-shrink-0 mt-0.5" />
          <span>{state.error}</span>
        </div>
      )}

      {capability === 'chat' && <details className="rounded-lg border border-slate-700 p-3">
        <summary className="cursor-pointer text-sm text-slate-300">Enter a model ID manually</summary>
        <div className="mt-3 space-y-2">
          <label className="block text-sm text-slate-300">Model ID
            <input value={manualModelId} maxLength={128} placeholder="my-model"
              onChange={event => setManualModelId(event.target.value)}
              className="mt-2 block w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white" />
          </label>
          <button type="button" disabled={!state.endpointUrl || !manualModelId.trim() || state.isLoading}
            className="rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-300 disabled:opacity-40"
            onClick={() => {
              try {
                modelCatalogUrl(state.endpointUrl);
                const id = manualModelId.trim();
                const models = readEndpointModels({ object: 'list', data: [...state.models, { id, displayName: id }] }, 'chat');
                onChange({ ...state, models, selectedModelId: id, isConnected: true, catalogVerified: false, error: null });
                setManualModelId('');
              } catch (failure) { onChange({ ...state, error: failure instanceof Error ? failure.message : 'Couldn’t add this model.' }); }
            }}>Add model</button>
          <p className="text-xs text-slate-400">For endpoints without model discovery. Availability is checked when you use the model.</p>
        </div>
      </details>}

      {/* Model Selection */}
      {state.models.length > 0 && (
        <div>
          <label className="block text-sm font-medium text-slate-300 mb-2">Model</label>
          <div className="grid grid-cols-2 gap-2">
            {state.models.map(model => (
              <button
                key={model.id}
                onClick={() => {
                  onChange({
                    ...state,
                    selectedModelId: model.id,
                    selectedVoiceId:
                      capability === 'tts' ? (model.voices?.[0]?.id ?? '') : undefined,
                  });
                }}
                className={`
                  p-3 rounded-lg border text-left transition-all
                  ${
                    state.selectedModelId === model.id
                      ? 'border-purple-500 bg-purple-500/10'
                      : 'border-slate-700 hover:border-slate-600 bg-slate-800/50'
                  }
                `}
              >
                <div className="flex items-center justify-between">
                  <span className="font-medium text-white text-sm">
                    {model.displayName || model.id}
                  </span>
                  {state.selectedModelId === model.id && (
                    <Check size={14} className="text-purple-500" />
                  )}
                </div>
                {model.languages && (
                  <p className="text-xs text-slate-500 mt-1">
                    {model.languages.slice(0, 5).join(', ')}
                    {model.languages.length > 5 && '...'}
                  </p>
                )}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Voice Selection (TTS only) */}
      {capability === 'tts' && voices.length > 0 && (
        <div>
          <label className="block text-sm font-medium text-slate-300 mb-2">Voice</label>
          <div className="grid grid-cols-3 gap-2">
            {voices.map(voice => (
              <button
                key={voice.id}
                onClick={() => onChange({ ...state, selectedVoiceId: voice.id })}
                className={`
                  px-3 py-2 rounded-lg border text-sm transition-all
                  ${
                    state.selectedVoiceId === voice.id
                      ? 'border-purple-500 bg-purple-500/10 text-white'
                      : 'border-slate-700 hover:border-slate-600 text-slate-400 hover:text-white'
                  }
                `}
              >
                <span>{voice.displayName || voice.id}</span>
                {voice.gender && (
                  <span className="text-xs text-slate-500 ml-1">({voice.gender})</span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Help link */}
      <div className="pt-2 border-t border-slate-700">
        <a
          href="https://docs.aglit.ai/model-spi"
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs text-slate-500 hover:text-purple-400 flex items-center gap-1 transition-colors"
        >
          <ExternalLink size={12} />
          Learn how to create a Model SPI-compatible endpoint
        </a>
      </div>
    </div>
  );
}

export default CustomEndpointConfig;
