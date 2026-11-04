// Persisted sessions may still name the retired desktop GLM model.
// Keep recognition and availability helpers until those sessions are normalized.
export const GLM_FALLBACK_MODEL = 'glm-5.3-flash-cloudflare';

export const isGlmFallbackActive = (_now = Date.now()): boolean => false;

export const isGlmFallbackModel = (model: string | null | undefined): boolean =>
  model === GLM_FALLBACK_MODEL;
