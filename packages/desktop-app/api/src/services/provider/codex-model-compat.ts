// Aglit's default routed Codex model is Astra. Persisted Sol/Terra/Luna slugs
// and unknown names upgrade to Astra so resumed employee sessions do not stay
// on the old 5.6 default. The Aglit provider still owns failover.
import { GLM_FALLBACK_MODEL } from './glm-fallback';

export const DEFAULT_CODEX_COMPATIBLE_MODEL = 'gpt-6-astra';

const CODEX_COMPATIBLE_MODELS = new Set([
  GLM_FALLBACK_MODEL,
  DEFAULT_CODEX_COMPATIBLE_MODEL,
  'gpt-6-astra',
  'gpt-5.3-codex',
  'gpt-5.3-codex-spark',
  'gpt-5.1-codex-max',
  'gpt-5.1-codex',
  'gpt-5.1-codex-mini',
  'gpt-5.1',
]);

export const normalizeCodexCompatibleModel = (
  provider: string | undefined | null,
  model: string | null | undefined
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

  if (
    trimmed === 'gpt-5.6' ||
    trimmed === 'gpt-5.6-sol' ||
    trimmed === 'gpt-5.6-terra' ||
    trimmed === 'gpt-5.6-luna'
  ) {
    return DEFAULT_CODEX_COMPATIBLE_MODEL;
  }

  if (CODEX_COMPATIBLE_MODELS.has(trimmed)) {
    return trimmed;
  }

  // Persisted task/session metadata can outlive a model migration. Do not let an old
  // explicit slug silently reintroduce a retired model into new or resumed work.
  return DEFAULT_CODEX_COMPATIBLE_MODEL;
};
