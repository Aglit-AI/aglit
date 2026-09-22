// GLM Flash is a first-class Aglit proxy peer with Codex and Grok.
// Spend cap and fixed deadline still gate availability. Keep in sync with
// model-proxy-service/src/glm-fallback.ts.
export const GLM_FALLBACK_MODEL = 'glm-5.3-flash-cloudflare';
export const GLM_FALLBACK_EXPIRES_AT = '2026-10-26T07:36:51.101Z';
export const GLM_FALLBACK_SPEND_LIMIT_USD = 1000;
// GLM is retired from desktop routing. Keep the legacy helpers temporarily so
// persisted sessions normalize away from the old model without reintroducing it.
export const AGLIT_PROXY_PEERS = ['codex', 'grok'] as const;
export type AglitProxyPeer = (typeof AGLIT_PROXY_PEERS)[number];

export const isGlmFallbackActive = (_now = Date.now()): boolean => false;

export const isGlmFallbackModel = (model: string | null | undefined): boolean =>
  model === GLM_FALLBACK_MODEL;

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
