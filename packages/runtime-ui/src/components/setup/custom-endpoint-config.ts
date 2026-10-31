import type { ProviderModelSettings, RegisteredEndpoint } from '@aglit-ai/types';

export type EndpointCapability = 'chat' | 'vision' | 'tts' | 'stt' | 'embedding';

export interface CustomHeader {
  id: string;
  name: string;
  value: string;
  isSecret?: boolean;
}

export interface CustomEndpointModel {
  id: string;
  displayName?: string;
  isDefault?: boolean;
  // TTS-specific
  voices?: Array<{
    id: string;
    displayName?: string;
    gender?: string;
    languages?: string[];
  }>;
  // Vision-specific
  supportsVision?: boolean;
  // STT-specific
  languages?: string[];
  supportsDiarization?: boolean;
}

export interface CustomEndpointState {
  endpointUrl: string;
  endpointId?: string;
  managedProvider?: 'aglit';
  headers: CustomHeader[];
  models: CustomEndpointModel[];
  selectedModelId: string;
  selectedVoiceId?: string;
  providerName?: string;
  isLoading: boolean;
  isConnected: boolean;
  error: string | null;
}

export function createCustomEndpointState(): CustomEndpointState {
  return {
    endpointUrl: '',
    headers: [],
    models: [],
    selectedModelId: '',
    selectedVoiceId: undefined,
    providerName: undefined,
    isLoading: false,
    isConnected: false,
    error: null,
  };
}

export function modelCatalogUrl(endpointUrl: string): string {
  const url = new URL(endpointUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error('Enter an HTTP endpoint URL without credentials or query parameters');
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '') + '/v1/models';
  return url.href;
}

/** Accept Model SPI catalogs and OpenAI-compatible chat catalogs. */
export function readEndpointModels(catalog: any, capability: EndpointCapability): CustomEndpointModel[] {
  const source = catalog?.models?.[capability] ??
    (catalog?.object === 'list' && ['chat', 'vision'].includes(capability) ? catalog.data : []);
  if (!Array.isArray(source) || source.length > 512) throw new Error('Invalid model catalog');
  const seen = new Set<string>();
  return source.filter(model => capability !== 'vision' || catalog?.models?.vision || model?.supportsVision === true)
    .map(model => {
      if (!model || typeof model.id !== 'string' || !model.id.trim() || model.id.length > 128 || seen.has(model.id))
        throw new Error('Invalid model catalog');
      seen.add(model.id);
      return { ...model, displayName: model.displayName ?? model.name ?? model.id };
    });
}

export function customChatProviderSettings(
  state: CustomEndpointState, existing: RegisteredEndpoint[],
): ProviderModelSettings {
  if (!state.isConnected || !state.models.some(model => model.id === state.selectedModelId))
    throw new Error('Connect and select an available model first');
  if (state.managedProvider && (state.managedProvider !== 'aglit' || state.endpointId !== 'aglit-model-proxy' ||
      state.endpointUrl !== 'https://models.aglit.ai' || state.headers.length))
    throw new Error('Invalid managed endpoint configuration');
  const id = state.endpointId ?? crypto.randomUUID();
  const previous = existing.find(endpoint => endpoint.id === id);
  const endpoint: RegisteredEndpoint = {
    ...previous, id, name: state.providerName || state.endpointUrl, endpointUrl: state.endpointUrl,
    providerName: state.providerName, capabilities: [...new Set([...(previous?.capabilities ?? []), 'chat' as const])],
    headers: state.headers.map(({ name, value, isSecret }) => ({ name, value, isSecret })),
    models: { ...previous?.models, chat: state.models },
    createdAt: previous?.createdAt ?? new Date().toISOString(), lastVerifiedAt: new Date().toISOString(), isHealthy: true,
  };
  return { chatProvider: state.managedProvider ?? 'custom', chatModel: state.selectedModelId, chatEndpointId: id,
    customEndpoints: [...existing.filter(value => value.id !== id), endpoint] };
}
