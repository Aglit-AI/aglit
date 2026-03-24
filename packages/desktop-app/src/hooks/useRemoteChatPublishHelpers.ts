import type { ApiAgent } from '../types/api';

const EXACT_EMAIL_PATTERN_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DOMAIN_WILDCARD_PATTERN_RE = /^\*@[a-z0-9.-]+\.[a-z]{2,}$/i;
const COMPANY_DOMAIN_PATTERN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

export const normalizeAllowedEmailPatterns = (patterns: string[]): string[] => {
  const unique = new Set<string>();
  for (const raw of patterns) {
    const normalized = raw.trim().toLowerCase();
    if (!normalized) {
      continue;
    }
    if (!EXACT_EMAIL_PATTERN_RE.test(normalized) && !DOMAIN_WILDCARD_PATTERN_RE.test(normalized)) {
      continue;
    }
    unique.add(normalized);
  }
  return Array.from(unique);
};

export const resolveWorkspaceAllowedEmailPatterns = (agent: ApiAgent | null): string[] => {
  const managedSource =
    agent && typeof agent === 'object'
      ? ((agent as Record<string, unknown>).managedSource as Record<string, unknown> | null)
      : null;
  const companyIdRaw =
    managedSource && typeof managedSource.companyId === 'string'
      ? managedSource.companyId
      : undefined;
  const companyId = companyIdRaw?.trim().toLowerCase() || '';

  const explicit = normalizeAllowedEmailPatterns(
    Array.isArray(managedSource?.remoteAccessAllowedEmailPatterns)
      ? managedSource.remoteAccessAllowedEmailPatterns.filter(
          (entry: unknown): entry is string => typeof entry === 'string'
        )
      : []
  );
  if (explicit.length > 0) {
    return explicit;
  }
  if (COMPANY_DOMAIN_PATTERN_RE.test(companyId)) {
    return [`*@${companyId}`];
  }
  return [];
};
