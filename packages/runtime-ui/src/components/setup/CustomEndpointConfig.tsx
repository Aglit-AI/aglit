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

import { useCallback, useEffect, useState } from 'react';
import { typedApi } from '@/api/desktop-api';
import type { ResponseBody } from '@aglit-ai/types/generated/desktop-api-types';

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
  const [showHeaders, setShowHeaders] = useState(state.headers.length > 0);

  const [presets, setPresets] = useState<ResponseBody<'/system/model-endpoints', 'get'>['endpoints']>([]);
  const [presetError, setPresetError] = useState<string | null>(null);
  useEffect(() => {
    if (capability !== 'chat') return;
    let cancelled = false;
    void typedApi.get('/system/model-endpoints').then(result => {
      if (!cancelled) setPresets(result.endpoints);
    }).catch(() => { if (!cancelled) setPresetError('Managed model endpoints are temporarily unavailable.'); });
    return () => { cancelled = true; };
  }, [capability]);

  useEffect(() => {
    if (!state.managedProvider) return;
    const preset = presets.find(value => value.endpoint.id === state.endpointId);
    if (!preset || preset.endpoint.endpointUrl !== state.endpointUrl) return;
    const models = readEndpointModels({ models: preset.endpoint.models }, 'chat');
    const selectedModelId = models.some(model => model.id === state.selectedModelId)
      ? state.selectedModelId : models.find(model => model.isDefault)?.id ?? models[0]?.id ?? '';
    if (!state.isConnected) onChange({ ...state, models, selectedModelId,
      headers: [], isConnected: models.length > 0, error: null });
  }, [presets, state, onChange]);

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
        selectedModelId: defaultModel?.id ?? '',
        selectedVoiceId: capability === 'tts' ? (defaultModel?.voices?.[0]?.id ?? '') : undefined,
        providerName: catalog.displayName ?? catalog.providerId,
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
        {state.isConnected && <Check size={16} className="text-green-400" />}
      </div>

      {presets.length > 0 && (
        <label className="block text-sm text-slate-300">
          Configuration
          <select
            aria-label="Endpoint configuration"
            className="mt-2 w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-white"
            value={state.managedProvider ? state.endpointId : ''}
            onChange={event => {
              const preset = presets.find(value => value.endpoint.id === event.target.value);
              if (!preset) { onChange(createCustomEndpointState()); return; }
              const models = readEndpointModels({ models: preset.endpoint.models }, 'chat');
              onChange({ ...createCustomEndpointState(), endpointId: preset.endpoint.id,
                endpointUrl: preset.endpoint.endpointUrl, providerName: preset.endpoint.name,
                managedProvider: preset.chatProvider, models,
                selectedModelId: models.find(model => model.isDefault)?.id ?? models[0]?.id ?? '',
                isConnected: models.length > 0 });
            }}
          >
            <option value="">Custom endpoint</option>
            {presets.map(preset => <option key={preset.endpoint.id} value={preset.endpoint.id}>{preset.endpoint.name}</option>)}
          </select>
        </label>
      )}
      {presetError && <p role="status" className="text-xs text-amber-300">{presetError}</p>}
      {state.managedProvider && <p className="text-xs text-slate-400">Uses this device’s existing authentication.</p>}

      {/* Endpoint URL */}
      <div>
        <label className="block text-sm font-medium text-slate-300 mb-2">Endpoint URL</label>
        <div className="flex gap-2">
          <input
            type="url"
            value={state.endpointUrl}
            disabled={Boolean(state.managedProvider)}
            onChange={e => onChange({ ...state, endpointUrl: e.target.value, isConnected: false, models: [], selectedModelId: '' })}
            placeholder={t('dialogs.customEndpoint.placeholder')}
            className="flex-1 px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-white placeholder-slate-500 focus:border-purple-500 focus:outline-none focus:ring-1 focus:ring-purple-500"
          />
          <button
            onClick={handleFetchModels}
            disabled={!state.endpointUrl || state.isLoading || Boolean(state.managedProvider)}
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
          {state.managedProvider ? 'Models discovered through the authenticated device proxy.' : 'Supports Model SPI and OpenAI-compatible GET /v1/models catalogs.'}
        </p>
      </div>

      {/* Headers Section */}
      {!state.managedProvider && <div className="border border-slate-700 rounded-lg overflow-hidden">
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
      </div>}

      {/* Error message */}
      {state.error && (
        <div className="p-3 bg-red-500/10 border border-red-500/30 rounded-lg text-red-400 text-sm flex items-start gap-2">
          <X size={16} className="flex-shrink-0 mt-0.5" />
          <span>{state.error}</span>
        </div>
      )}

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
