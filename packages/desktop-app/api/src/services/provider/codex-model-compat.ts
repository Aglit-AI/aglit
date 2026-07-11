// Keep this fallback on the current Aglit-default Codex model while still
// accepting older explicitly requested variants. Unknown slugs should land on
// the same launch model used across task entrypoints instead of silently
// downgrading to an older default.
export const DEFAULT_CODEX_COMPATIBLE_MODEL = 'gpt-5.6';

const CODEX_COMPATIBLE_MODELS = new Set([
  DEFAULT_CODEX_COMPATIBLE_MODEL,
  'gpt-5.6',
  'gpt-5.4',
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

  if (CODEX_COMPATIBLE_MODELS.has(trimmed)) {
    return trimmed;
  }

  return DEFAULT_CODEX_COMPATIBLE_MODEL;
};
