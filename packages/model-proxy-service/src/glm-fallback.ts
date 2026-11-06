import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { sanitizeCodexResponsesRecord } from './sanitize-codex-responses.js';

// Keep in sync with desktop provider/glm-fallback.ts; the gateway is authoritative.
export const GLM_FALLBACK_MODEL = 'glm-5.3-flash-cloudflare';
export const GLM_FALLBACK_EXPIRES_AT = '2026-10-26T07:36:51.101Z';
export const GLM_FALLBACK_SPEND_LIMIT_USD = 1000;
export const GROK_FALLBACK_MODEL = 'grok-4.6';

export const AGLIT_PROXY_PEERS = ['codex', 'grok', 'glm'] as const;
export type AglitProxyPeer = (typeof AGLIT_PROXY_PEERS)[number];

export const hashAglitAssignmentKey = (value: string): number => {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
};

export const assignAglitProxyPeer = (
  assignmentKey: string | null | undefined,
  peers: readonly AglitProxyPeer[] = AGLIT_PROXY_PEERS
): AglitProxyPeer => {
  if (!peers.length) return 'codex';
  if (!assignmentKey) return peers[0];
  return peers[hashAglitAssignmentKey(assignmentKey) % peers.length];
};

// @cf/zai-org/glm-5.3-flash listed Workers AI prices. Charge unknown token
// totals as uncached input so the cap is conservative on missing breakdowns.
export const GLM_FALLBACK_INPUT_USD_PER_MILLION = 0.15;
export const GLM_FALLBACK_CACHED_INPUT_USD_PER_MILLION = 0.03;
export const GLM_FALLBACK_OUTPUT_USD_PER_MILLION = 0.5;

export type GlmFallbackConfig = {
  glmFallbackBaseUrl?: string | null;
  glmFallbackApiKey?: string | null;
  glmFallbackSpendLimitUsd?: number | null;
  glmFallbackSpendPath?: string | null;
};

export type GlmFallbackUsage = {
  inputTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
  cachedInputTokens?: number | null;
};

export type GlmFallbackSpend = {
  spentUsd?: number;
  spendLimitUsd?: number;
};

const failure = (status: number, code: string, message: string): Response =>
  Response.json({ error: { code, message } }, { status });

export const GLM_FALLBACK_IN_FLIGHT_TTL_MS = 120_000;
export const GLM_FALLBACK_DEDUP_WINDOW_MS = 3_000;
export type GlmFallbackClaim = 'ok' | 'in_flight' | 'duplicate';

const glmInFlight = new Map<string, number>();
const glmRecent = new Map<string, number>();

export const glmFallbackRequestKey = (scope: string, body: Buffer): string =>
  createHash('sha256').update(scope).update('\0').update(body).digest('hex');

export const claimGlmFallbackRequest = (key: string, now = Date.now()): GlmFallbackClaim => {
  const startedAt = glmInFlight.get(key);
  if (startedAt != null && now - startedAt < GLM_FALLBACK_IN_FLIGHT_TTL_MS) {
    return 'in_flight';
  }
  const completedAt = glmRecent.get(key);
  if (completedAt != null && now - completedAt < GLM_FALLBACK_DEDUP_WINDOW_MS) {
    return 'duplicate';
  }
  glmInFlight.set(key, now);
  return 'ok';
};

export const releaseGlmFallbackRequest = (key: string, now = Date.now()): void => {
  glmInFlight.delete(key);
  glmRecent.set(key, now);
  if (glmRecent.size <= 256) return;
  const oldestKey = glmRecent.keys().next().value;
  if (oldestKey) glmRecent.delete(oldestKey);
};

export const resetGlmFallbackDedupForTests = (): void => {
  glmInFlight.clear();
  glmRecent.clear();
};

const attachGlmDedupRelease = (response: Response, requestKey: string): Response => {
  if (!response.body) {
    releaseGlmFallbackRequest(requestKey);
    return response;
  }
  const { readable, writable } = new TransformStream();
  void response.body.pipeTo(writable).finally(() => {
    releaseGlmFallbackRequest(requestKey);
  });
  return new Response(readable, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
};

export const isGlmFallbackExpired = (now = Date.now()): boolean =>
  !Number.isFinite(now) || now >= Date.parse(GLM_FALLBACK_EXPIRES_AT);

export const resolveGlmFallbackSpendLimitUsd = (value?: number | null): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : GLM_FALLBACK_SPEND_LIMIT_USD;

export const estimateGlmFallbackCostUsd = (usage: GlmFallbackUsage | null | undefined): number => {
  if (!usage) {
    return 0;
  }
  const cached = Math.max(0, usage.cachedInputTokens ?? 0);
  const input = Math.max(0, (usage.inputTokens ?? 0) - cached);
  const output = Math.max(0, usage.outputTokens ?? 0);
  if (input === 0 && output === 0 && (usage.totalTokens ?? 0) > 0) {
    return ((usage.totalTokens ?? 0) / 1_000_000) * GLM_FALLBACK_INPUT_USD_PER_MILLION;
  }
  return (
    (input / 1_000_000) * GLM_FALLBACK_INPUT_USD_PER_MILLION +
    (cached / 1_000_000) * GLM_FALLBACK_CACHED_INPUT_USD_PER_MILLION +
    (output / 1_000_000) * GLM_FALLBACK_OUTPUT_USD_PER_MILLION
  );
};

export const isGlmFallbackSpendAvailable = (
  spentUsd: number,
  spendLimitUsd = GLM_FALLBACK_SPEND_LIMIT_USD
): boolean => spendLimitUsd <= 0 || spentUsd < spendLimitUsd;

export const readGlmFallbackSpendUsd = (spendPath?: string | null): number => {
  if (!spendPath?.trim()) {
    return 0;
  }
  try {
    const parsed = JSON.parse(readFileSync(spendPath, 'utf8')) as { spentUsd?: unknown };
    const spent = typeof parsed.spentUsd === 'number' ? parsed.spentUsd : Number(parsed.spentUsd);
    return Number.isFinite(spent) && spent > 0 ? spent : 0;
  } catch {
    return 0;
  }
};

export const writeGlmFallbackSpendUsd = (
  spendPath: string | null | undefined,
  spentUsd: number
): void => {
  if (!spendPath?.trim()) {
    return;
  }
  const next = Number.isFinite(spentUsd) && spentUsd > 0 ? spentUsd : 0;
  mkdirSync(dirname(spendPath), { recursive: true, mode: 0o700 });
  writeFileSync(
    spendPath,
    `${JSON.stringify({ spentUsd: next, updatedAt: new Date().toISOString() })}\n`,
    { encoding: 'utf8', mode: 0o600 }
  );
};

export const addGlmFallbackSpendUsd = (
  spendPath: string | null | undefined,
  costUsd: number
): number => {
  const current = readGlmFallbackSpendUsd(spendPath);
  const next = current + (Number.isFinite(costUsd) && costUsd > 0 ? costUsd : 0);
  writeGlmFallbackSpendUsd(spendPath, next);
  return next;
};

const isOpaqueFallbackInputItem = (item: unknown): boolean => {
  if (!item || typeof item !== 'object') {
    return false;
  }
  const record = item as { type?: unknown; encrypted_content?: unknown };
  return (
    record.type === 'item_reference' ||
    (record.type === 'reasoning' && Boolean(record.encrypted_content))
  );
};

export const rewriteInferenceBodyForFallback = (
  body: Buffer,
  model: string
): { body: Buffer; applied: boolean; reason: string } => {
  try {
    const parsed = JSON.parse(body.toString('utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { body, applied: false, reason: 'body_not_json_object' };
    }
    const sanitized = sanitizeCodexResponsesRecord({
      ...(parsed as Record<string, unknown>),
      model,
    });
    const record = sanitized.record;
    delete record.previous_response_id;
    delete record.service_tier;
    if (Array.isArray(record.input)) {
      record.input = record.input.filter(item => !isOpaqueFallbackInputItem(item));
    }
    record.store = false;
    return {
      body: Buffer.from(JSON.stringify(record)),
      applied: true,
      reason: 'rewritten_for_provider_fallback',
    };
  } catch {
    return { body, applied: false, reason: 'body_not_json' };
  }
};

// Called only after the existing signed dispatch boundary has authenticated the request.
export async function forwardGlmFallback(
  body: Buffer,
  config: GlmFallbackConfig,
  scope: string,
  signal: AbortSignal,
  now = Date.now(),
  spend: GlmFallbackSpend = {},
  format: 'responses' | 'chat_completions' = 'responses'
): Promise<Response> {
  if (isGlmFallbackExpired(now)) {
    return failure(
      410,
      'glm_fallback_expired',
      `GLM fallback expired at ${GLM_FALLBACK_EXPIRES_AT}.`
    );
  }
  const spendLimitUsd = resolveGlmFallbackSpendLimitUsd(
    spend.spendLimitUsd ?? config.glmFallbackSpendLimitUsd
  );
  const spentUsd = spend.spentUsd ?? readGlmFallbackSpendUsd(config.glmFallbackSpendPath);
  if (!isGlmFallbackSpendAvailable(spentUsd, spendLimitUsd)) {
    return failure(
      429,
      'glm_fallback_spend_limit',
      `GLM fallback reached the $${spendLimitUsd} spending limit.`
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
  if (payload.previous_response_id || input.some(item => isOpaqueFallbackInputItem(item))) {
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
  const requestKey = glmFallbackRequestKey(`${scope}\0${format}`, body);
  const claim = claimGlmFallbackRequest(requestKey, now);
  if (claim !== 'ok') {
    return failure(429, 'glm_duplicate_request', 'A matching GLM request is already in flight.');
  }
  // Do not forward user OAuth tokens, signed dispatch headers, or account metadata.
  try {
    const path = format === 'chat_completions' ? 'chat/completions' : 'responses';
    const response = await fetch(`${base.toString().replace(/\/$/, '')}/${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.glmFallbackApiKey.trim()}`,
        'x-session-affinity': affinity,
      },
      body: new Uint8Array(body),
      signal,
      redirect: 'error',
    });
    return attachGlmDedupRelease(response, requestKey);
  } catch (error) {
    releaseGlmFallbackRequest(requestKey);
    throw error;
  }
}
