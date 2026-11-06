import { REMOTE_ACCESS_API_URL, REMOTE_SURFACE_HOST_URL } from '../config/mobileRuntimeConfig';
import type { ConversationSummary, RecentConversationPreviewParts } from '../types/mobileApp';
import { normalizeConversationPreviewText } from '../utils/mobilePreviewText';

export const toAbsoluteUrl = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  try {
    if (/^\/remote-access\/api(?:\/|$)/i.test(trimmed)) {
      const remoteAccessOrigin = new URL(REMOTE_ACCESS_API_URL).origin;
      return new URL(trimmed, remoteAccessOrigin).toString();
    }
    return new URL(trimmed, REMOTE_SURFACE_HOST_URL).toString();
  } catch {
    return null;
  }
};

export const isProtectedSessionAssetUrl = (value: string | null | undefined): boolean => {
  const absolute = toAbsoluteUrl(value);
  if (!absolute) {
    return false;
  }
  try {
    const url = new URL(absolute);
    return (
      url.pathname.includes('/session-assets/') ||
      url.pathname.includes('/system/package-resources/references/')
    );
  } catch {
    return false;
  }
};

export const normalizeSessionAssetPathForMobile = (pathname: string): string =>
  pathname
    .replace(/^\/remote-access\/(?:public|user)(?:\/api)?/i, '')
    .replace(/^\/remote-access\/api/i, '')
    .replace(/^\/api/i, '');

export const resolveRemoteProtectedAssetUrl = (value: string | null | undefined): string | null => {
  const absolute = toAbsoluteUrl(value);
  if (!absolute) {
    return null;
  }
  try {
    const parsed = new URL(absolute);
    const normalizedPathname = normalizeSessionAssetPathForMobile(parsed.pathname);
    if (!normalizedPathname.includes('/session-assets/')) {
      return absolute;
    }
    const remoteAssetUrl = new URL(`${REMOTE_ACCESS_API_URL}${normalizedPathname}`);
    remoteAssetUrl.search = parsed.search;
    return remoteAssetUrl.toString();
  } catch {
    return absolute;
  }
};

export const buildProtectedAssetImageSource = (
  value: string | null | undefined,
  headers?: Record<string, string>
): { uri: string; headers?: Record<string, string> } | undefined => {
  const resolvedUrl = resolveRemoteProtectedAssetUrl(value);
  if (!resolvedUrl) {
    return undefined;
  }
  return headers && isProtectedSessionAssetUrl(resolvedUrl)
    ? { uri: resolvedUrl, headers }
    : { uri: resolvedUrl };
};

export const buildProtectedAssetAudioSource = (
  value: string | null | undefined,
  headers?: Record<string, string>
): string | { uri: string; headers: Record<string, string> } | null => {
  const resolvedUrl = resolveRemoteProtectedAssetUrl(value);
  if (!resolvedUrl) {
    return null;
  }
  return headers && isProtectedSessionAssetUrl(resolvedUrl)
    ? { uri: resolvedUrl, headers }
    : resolvedUrl;
};

export const resolveSessionAssetEmployeeIdFromUrl = (value: string | null | undefined): string | null => {
  const absolute = toAbsoluteUrl(value);
  if (!absolute) {
    return null;
  }
  try {
    const url = new URL(absolute);
    return url.searchParams.get('employeeId');
  } catch {
    return null;
  }
};

export const resolveChatLandingSuggestionImageUrl = (
  value: string | null | undefined
): string | undefined => resolveRemoteProtectedAssetUrl(value) ?? undefined;

export const truncatePreviewDebugText = (
  value: string | null | undefined,
  maxLength = 120
): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.length <= maxLength) {
    return trimmed;
  }
  return `${trimmed.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
};

export const resolveConversationPreviewParts = (
  conversation: ConversationSummary | Record<string, unknown>
): RecentConversationPreviewParts => {
  const sessionContext = (conversation as ConversationSummary).sessionContext as
    | Record<string, unknown>
    | undefined;
  const firstMessage =
    (typeof sessionContext?.recentPreviewFirstMessage === 'string'
      ? sessionContext.recentPreviewFirstMessage
      : null) ?? null;
  const latestMessage =
    (typeof sessionContext?.recentPreviewLatestMessage === 'string'
      ? sessionContext.recentPreviewLatestMessage
      : null) ?? null;
  const fallbackText =
    (typeof (conversation as ConversationSummary).preview === 'string'
      ? (conversation as ConversationSummary).preview
      : null) ?? null;
  return {
    firstMessage: normalizeConversationPreviewText(firstMessage),
    latestMessage: normalizeConversationPreviewText(latestMessage),
    latestIsReasoning: sessionContext?.recentPreviewLatestIsReasoning === true,
    fallbackText: normalizeConversationPreviewText(fallbackText),
  };
};

export const resolveConversationPreviewFramePath = (
  conversation: ConversationSummary | Record<string, unknown>
): string | null => {
  const sessionContext = (conversation as ConversationSummary).sessionContext as
    | Record<string, unknown>
    | undefined;
  const candidate =
    (typeof sessionContext?.coverImageAssetUri === 'string' && sessionContext.coverImageAssetUri.trim()
      ? sessionContext.coverImageAssetUri
      : null) ??
    (typeof sessionContext?.recentPreviewFramePath === 'string'
      ? sessionContext.recentPreviewFramePath
      : null) ??
    (typeof (conversation as ConversationSummary).recentPreviewFramePath === 'string'
      ? (conversation as ConversationSummary).recentPreviewFramePath
      : null) ??
    (typeof (conversation as ConversationSummary).previewFramePath === 'string'
      ? (conversation as ConversationSummary).previewFramePath
      : null);
  return candidate ? candidate.trim() || null : null;
};

export const isRenderableRecentPreviewFramePath = (
  value: string | null | undefined
): boolean => {
  const absolute = toAbsoluteUrl(value);
  if (!absolute) {
    return false;
  }
  try {
    const url = new URL(absolute);
    return url.pathname.length > 1;
  } catch {
    return false;
  }
};

export const toMobileSessionPreviewUrl = (value: string | null | undefined): string | null =>
  resolveRemoteProtectedAssetUrl(value);
