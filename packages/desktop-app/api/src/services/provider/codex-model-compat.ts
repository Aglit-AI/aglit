// Keep this fallback on the current Aglit-default Codex model while still
// accepting older explicitly requested variants. Unknown slugs should land on
// the same launch model used across task entrypoints instead of silently
// downgrading to an older default.
// Keep managed Codex sessions on the explicit flagship Sol slug. Normalize the bare alias and
// persisted sibling-tier selections so every managed entrypoint launches the same model.
import { GLM_FALLBACK_MODEL } from './glm-fallback';

export const DEFAULT_CODEX_COMPATIBLE_MODEL = 'gpt-5.6-sol';

const CODEX_COMPATIBLE_MODELS = new Set([
  GLM_FALLBACK_MODEL,
  DEFAULT_CODEX_COMPATIBLE_MODEL,
  'gpt-6-astra',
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

  if (trimmed === 'gpt-5.6' || trimmed === 'gpt-5.6-terra' || trimmed === 'gpt-5.6-luna') {
    return DEFAULT_CODEX_COMPATIBLE_MODEL;
  }

  if (CODEX_COMPATIBLE_MODELS.has(trimmed)) {
    return trimmed;
  }

  // Persisted task/session metadata can outlive a model migration. Do not let an old
  // explicit slug silently reintroduce a retired model into new or resumed work.
  return DEFAULT_CODEX_COMPATIBLE_MODEL;
};
