import { createHash } from 'node:crypto';

// Keep in sync with desktop provider/glm-fallback.ts; the gateway is authoritative.
export const GLM_FALLBACK_MODEL = 'glm-5.3-flash-cloudflare';
export const GLM_FALLBACK_EXPIRES_AT = '2026-10-26T07:36:51.101Z';

export type GlmFallbackConfig = {
  glmFallbackBaseUrl?: string | null;
  glmFallbackApiKey?: string | null;
};

const failure = (status: number, code: string, message: string): Response =>
  Response.json({ error: { code, message } }, { status });

// Called only after the existing signed dispatch boundary has authenticated the request.
export async function forwardGlmFallback(
  body: Buffer,
  config: GlmFallbackConfig,
  scope: string,
  signal: AbortSignal,
  now = Date.now()
): Promise<Response> {
  if (!Number.isFinite(now) || now >= Date.parse(GLM_FALLBACK_EXPIRES_AT)) {
    return failure(
      410,
      'glm_fallback_expired',
      `GLM fallback expired at ${GLM_FALLBACK_EXPIRES_AT}.`
    );
  }
  if (!config.glmFallbackBaseUrl || !config.glmFallbackApiKey?.trim()) {
    return failure(
      503,
      'glm_fallback_unavailable',
      'The GLM compatibility service is not configured.'
    );
  }
  const base = new URL(config.glmFallbackBaseUrl);
  // The credentialed compatibility service must stay on Mike's loopback interface.
  if (
    base.protocol !== 'http:' ||
    !['127.0.0.1', '[::1]'].includes(base.hostname) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  ) {
    return failure(
      503,
      'glm_fallback_configuration',
      'GLM requires a private loopback compatibility service.'
    );
  }
  const payload = JSON.parse(body.toString('utf8')) as Record<string, unknown>;
  if (payload.model !== GLM_FALLBACK_MODEL) {
    return failure(
      400,
      'glm_model_unsupported',
      'Only the image-capable GLM Flash fallback is supported.'
    );
  }
  const input = Array.isArray(payload.input) ? payload.input : [];
  if (
    payload.previous_response_id ||
    input.some(
      item =>
        item &&
        typeof item === 'object' &&
        (item.type === 'item_reference' || (item.type === 'reasoning' && item.encrypted_content))
    )
  ) {
    return failure(
      409,
      'glm_continuation_unsupported',
      'GLM requires explicit conversation input, without opaque provider continuation state.'
    );
  }
  const affinity = createHash('sha256')
    .update(scope)
    .update('\0')
    .update(typeof payload.prompt_cache_key === 'string' ? payload.prompt_cache_key : '')
    .digest('hex');
  // Do not forward user OAuth tokens, signed dispatch headers, or account metadata.
  return fetch(`${base.toString().replace(/\/$/, '')}/responses`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${config.glmFallbackApiKey.trim()}`,
      'x-session-affinity': affinity,
    },
    body,
    signal,
    redirect: 'error',
  });
}
