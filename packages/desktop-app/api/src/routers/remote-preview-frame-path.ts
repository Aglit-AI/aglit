import { isAnySessionAssetUri, stripAnySessionAssetScheme } from '@aglit-ai/runtime-api/node/conversations/app-scheme';

const decodeUriComponentSafe = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const encodeSessionAssetPathSegment = (value: string): string =>
  encodeURIComponent(decodeUriComponentSafe(value));

const buildSessionAssetPathForRemote = (
  employeeId: string,
  sessionId: string,
  pathSegments: string[],
  search = ''
): string => {
  const encodedAgent = encodeURIComponent(employeeId);
  const encodedSession = encodeURIComponent(sessionId);
  const encodedRest = pathSegments
    .filter(segment => segment.length > 0)
    .map(encodeSessionAssetPathSegment)
    .join('/');

  if (!encodedRest) {
    return '';
  }

  return `/session-assets/sessions/${encodedSession}/${encodedRest}${search}`;
};

export const normalizePreviewFramePathForRemote = (
  rawFramePath: string | undefined,
  fallbackEmployeeId?: string,
  fallbackSessionId?: string
): string | undefined => {
  if (!rawFramePath || typeof rawFramePath !== 'string') {
    return undefined;
  }

  const trimmed = rawFramePath.trim();
  if (!trimmed) {
    return undefined;
  }

  const normalizedSessionAssetInput = isAnySessionAssetUri(trimmed)
    ? (() => {
        const withoutScheme = stripAnySessionAssetScheme(trimmed);
        return withoutScheme ? `/session-assets/${withoutScheme}` : trimmed;
      })()
    : trimmed;

  if (normalizedSessionAssetInput.startsWith('/session-assets/')) {
    try {
      const parsed = new URL(normalizedSessionAssetInput, 'http://aglit.local');
      const match = parsed.pathname.match(/^\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/);
      if (match) {
        const employeeId = decodeUriComponentSafe(match[1]);
        const sessionId = decodeUriComponentSafe(match[2]);
        const restOfPath = match[3];

        if (restOfPath === 'host-file') {
          const hostFilePath = parsed.searchParams.get('path')?.trim();
          if (!hostFilePath) {
            return undefined;
          }
          return `/session-assets/sessions/${encodeURIComponent(
            sessionId
          )}/host-file?path=${encodeURIComponent(hostFilePath)}`;
        }

        const search = parsed.search || '';
        const normalized = buildSessionAssetPathForRemote(
          employeeId,
          sessionId,
          restOfPath.split('/'),
          search
        );
        return normalized || undefined;
      }
    } catch {
      // Fall through to the generic handling below.
    }
  }

  if (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('data:')
  ) {
    return trimmed;
  }

  if (trimmed.startsWith('/')) {
    return trimmed;
  }

  if (!fallbackEmployeeId || !fallbackSessionId) {
    return undefined;
  }

  return buildSessionAssetPathForRemote(fallbackEmployeeId, fallbackSessionId, [trimmed]) || undefined;
};
