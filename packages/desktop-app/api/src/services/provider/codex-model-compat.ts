import { isProviderDefaultModelSelection } from '@aglit-ai/types';
import { hasCustomerModelCatalog, type CustomerModelCatalog } from './customer-model-catalog';

// Preserve supported explicit model choices. Role defaults belong to the agent,
// and model fallback belongs to the model proxy.
export const DEFAULT_CODEX_COMPATIBLE_MODEL = 'gpt-6.1-sol';

const CODEX_COMPATIBLE_MODELS = new Set([
  DEFAULT_CODEX_COMPATIBLE_MODEL,
  'gpt-6-astra',
  'gpt-6-sol',
  'gpt-6-luna',
  'gpt-5.6-sol',
  'gpt-5.6-terra',
  'gpt-5.6-luna',
  'gpt-5.3-codex',
  'gpt-5.3-codex-spark',
  'gpt-5.1-codex-max',
  'gpt-5.1-codex',
  'gpt-5.1-codex-mini',
  'gpt-5.1',
]);

export const normalizeCodexCompatibleModel = (
  provider: string | undefined | null,
  model: string | null | undefined,
  catalog?: CustomerModelCatalog | null
): string | null => {
  if (typeof model !== 'string') {
    return model ?? null;
  }
  if (provider !== 'codex') {
    return model;
  }

  const trimmed = model.trim();
  if (!trimmed) {
    return null;
  }

  // Validate against this request's account catalog. Another connection may be
  // refreshing concurrently; shared last-read state is not account authority.
  if (hasCustomerModelCatalog()) {
    if (!catalog) throw new Error('Connected account model catalog unavailable');
    if (isProviderDefaultModelSelection(trimmed)) return catalog.defaultModel;
    if (!catalog.models.some(value => value.id === trimmed))
      throw new Error('Selected model is unavailable for the connected account');
    return trimmed;
  }

  // Retire the old generic model alias.
  if (trimmed === 'gpt-5.6') return DEFAULT_CODEX_COMPATIBLE_MODEL;

  if (CODEX_COMPATIBLE_MODELS.has(trimmed)) {
    return trimmed;
  }

  // Persisted task/session metadata can outlive a model migration. Do not let an old
  // explicit slug silently reintroduce a retired model into new or resumed work.
  return DEFAULT_CODEX_COMPATIBLE_MODEL;
};
