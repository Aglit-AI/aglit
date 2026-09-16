// Temporary fallback approved September 16, 2026. Fixed deadline, never a rolling TTL.
// Keep in sync with model-proxy-service/src/glm-fallback.ts (gateway enforcement).
export const GLM_FALLBACK_MODEL = 'glm-5.3-flash-cloudflare';
export const GLM_FALLBACK_EXPIRES_AT = '2026-10-26T07:36:51.101Z';
export const GLM_FALLBACK_SPEND_LIMIT_USD = 1000;
export const isGlmFallbackActive = (now = Date.now()): boolean =>
  Number.isFinite(now) && now < Date.parse(GLM_FALLBACK_EXPIRES_AT);

export const isGlmFallbackModel = (model: string | null | undefined): boolean =>
  model === GLM_FALLBACK_MODEL;
