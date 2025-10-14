import { getApiUrl } from '../config/api';

export const SESSION_ASSET_SCHEME = 'aglit-session://';
const SHARED_ASSET_PREFIX = '~/.aglit-ai/';

const ensureLeadingSlash = (value: string) => (value.startsWith('/') ? value : `/${value}`);

const buildFromSegments = (segments: string[]): string | undefined => {
  if (segments.length < 4) {
    return undefined;
  }

  const [scope, agentId, sessionsLabel, sessionId, ...rest] = segments;
  if (scope !== 'agents' || sessionsLabel !== 'sessions') {
    return undefined;
  }

  const encodedAgent = encodeURIComponent(agentId);
  const encodedSession = encodeURIComponent(sessionId);
  const encodedRest = rest.map(part => encodeURIComponent(part)).join('/');

  return encodedRest
    ? `/session-assets/${encodedAgent}/${encodedSession}/${encodedRest}`
    : `/session-assets/${encodedAgent}/${encodedSession}`;
};

const normalizeCandidate = (candidate: string): string => {
  if (candidate.startsWith('/api/session-assets/')) {
    return candidate;
  }

  if (candidate.startsWith('/session-assets/')) {
    return candidate;
  }

  if (candidate.startsWith(SESSION_ASSET_SCHEME)) {
    const relative = candidate.slice(SESSION_ASSET_SCHEME.length);
    const segments = relative.split('/').filter(Boolean);
    const built = buildFromSegments(segments);
    return built ?? candidate;
  }

  if (candidate.startsWith('session-assets://')) {
    // Legacy scheme support
    const relative = candidate.replace('session-assets://', '');
    const segments = relative.split('/').filter(Boolean);
    const built = buildFromSegments(segments);
    return built ?? candidate;
  }

  if (candidate.startsWith(SHARED_ASSET_PREFIX) || candidate === '~/.aglit-ai') {
    const relative = candidate === '~/.aglit-ai'
      ? ''
      : candidate.slice(SHARED_ASSET_PREFIX.length);
    const segments = relative.split('/').filter(Boolean);
    const built = buildFromSegments(segments);
    return built ?? candidate;
  }

  return candidate;
};

export function buildSessionAssetUrl(
  candidate: string | null | undefined
): string | undefined {
  if (!candidate || typeof candidate !== 'string') {
    return undefined;
  }

  const normalized = normalizeCandidate(candidate.trim());
  if (normalized.startsWith('/session-assets/') || normalized.startsWith('/api/session-assets/')) {
    return normalized;
  }

  if (normalized.startsWith(SESSION_ASSET_SCHEME)) {
    const relative = normalized.slice(SESSION_ASSET_SCHEME.length);
    const segments = relative.split('/').filter(Boolean);
    const built = buildFromSegments(segments);
    return built;
  }

  if (normalized.startsWith(SHARED_ASSET_PREFIX)) {
    const relative = normalized.slice(SHARED_ASSET_PREFIX.length);
    const segments = relative.split('/').filter(Boolean);
    const built = buildFromSegments(segments);
    return built;
  }

  if (normalized.startsWith('/')) {
    return ensureLeadingSlash(normalized);
  }

  return undefined;
}

const toAbsolutePath = (path: string): string => {
  if (/^https?:\/\//i.test(path)) {
    return path;
  }
  return getApiUrl(path);
};

export const resolveSessionAssetSrc = (
  candidates: Array<string | null | undefined>
): string | undefined => {
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'string') {
      continue;
    }

    const trimmed = candidate.trim();
    if (!trimmed) {
      continue;
    }

    if (/^https?:\/\//i.test(trimmed)) {
      return trimmed;
    }

    const resolved = buildSessionAssetUrl(trimmed);
    if (resolved) {
      return toAbsolutePath(resolved);
    }
  }
  return undefined;
};
