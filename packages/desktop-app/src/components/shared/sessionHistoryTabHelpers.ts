import { SESSION_ASSET_SCHEME } from '@/components/shared/SecureMedia';
import type { TranslationKey } from '@aglit-ai/types';

export type SessionType = 'browser' | 'terminal' | 'desktop';
type TranslationFn = (key: TranslationKey, options?: Record<string, unknown>) => string;

export const deriveLatestFrameThumbnailPath = (path?: string | null): string | undefined => {
  if (typeof path !== 'string' || path.trim().length === 0) {
    return undefined;
  }
  const match = path.match(/^(.*\/live-streams\/[^/]+)\/frames\/frame-\d+\.(\w+)(\?.*)?$/i);
  if (!match) {
    return undefined;
  }
  const [, prefix, extension, suffix = ''] = match;
  return `${prefix}/latest.${extension}${suffix}`;
};

export const appendThumbnailVersion = (
  path: string | null,
  version: string | number | null | undefined
): string | null => {
  if (!path) {
    return null;
  }
  if (version === null || version === undefined || version === '') {
    return path;
  }
  const separator = path.includes('?') ? '&' : '?';
  return `${path}${separator}_thumb_v=${encodeURIComponent(String(version))}`;
};

const sanitizeStreamId = (value: string): string => value.replace(/[^a-zA-Z0-9_-]+/g, '_');

export const generateLiveStreamThumbnailPath = (
  streamId?: string | null,
  agentId?: string | null,
  sessionId?: string | null
): string | undefined => {
  if (typeof streamId !== 'string' || streamId.trim().length === 0) {
    return undefined;
  }
  if (typeof agentId !== 'string' || agentId.trim().length === 0) {
    return undefined;
  }
  if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
    return undefined;
  }
  const sanitized = sanitizeStreamId(streamId.trim());
  return `${SESSION_ASSET_SCHEME}agents/${encodeURIComponent(agentId)}/sessions/${encodeURIComponent(sessionId)}/live-streams/${sanitized}/latest.webp`;
};

export function formatRelativeTime(dateString: string, t: TranslationFn): string {
  const date = new Date(dateString);
  const now = new Date();
  const diffInSeconds = Math.floor((now.getTime() - date.getTime()) / 1000);

  if (diffInSeconds < 60) return t('common.time.justNow');
  if (diffInSeconds < 3600)
    return t('common.time.minutesAgo', { count: Math.floor(diffInSeconds / 60) });
  if (diffInSeconds < 86400)
    return t('common.time.hoursAgo', { count: Math.floor(diffInSeconds / 3600) });

  const days = Math.floor(diffInSeconds / 86400);
  if (days < 7) return t('common.time.daysAgo', { count: days });
  return date.toLocaleDateString();
}

export function formatDuration(
  startTime: string,
  endTime: string | undefined,
  isActive: boolean | undefined,
  t: TranslationFn
): string {
  const start = new Date(startTime);
  const end = endTime ? new Date(endTime) : new Date();

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return isActive
      ? t('common.sessionHistory.activeSession')
      : t('common.sessionHistory.sessionCompleted');
  }

  const diffMs = Math.max(0, end.getTime() - start.getTime());
  const totalSeconds = Math.floor(diffMs / 1000);
  const totalMinutes = Math.floor(totalSeconds / 60);
  const totalHours = Math.floor(totalMinutes / 60);
  const totalDays = Math.floor(totalHours / 24);

  const parts: string[] = [];
  if (totalDays > 0) {
    parts.push(`${totalDays}d`);
  }
  const remainingHours = totalHours % 24;
  if (remainingHours > 0) {
    parts.push(`${remainingHours}h`);
  }
  const remainingMinutes = totalMinutes % 60;
  if (remainingMinutes > 0 && parts.length < 2) {
    parts.push(`${remainingMinutes}m`);
  }

  if (parts.length === 0) {
    parts.push('<1m');
  }

  const label = parts.join(' ');
  return isActive
    ? t('common.sessionHistory.activeFor', { duration: label })
    : t('common.sessionHistory.completedIn', { duration: label });
}

export function getEmptyStateMessage(type: SessionType, t: TranslationFn) {
  switch (type) {
    case 'browser':
      return {
        title: t('common.sessionHistory.empty.browserTitle'),
        description: t('common.sessionHistory.empty.browserDescription'),
      };
    case 'terminal':
      return {
        title: t('common.sessionHistory.empty.terminalTitle'),
        description: t('common.sessionHistory.empty.terminalDescription'),
      };
    case 'desktop':
      return {
        title: t('common.sessionHistory.empty.desktopTitle'),
        description: t('common.sessionHistory.empty.desktopDescription'),
      };
  }
}

export function getDescription(type: SessionType, t: TranslationFn) {
  switch (type) {
    case 'browser':
      return t('common.sessionHistory.description.browser');
    case 'terminal':
      return t('common.sessionHistory.description.terminal');
    case 'desktop':
      return t('common.sessionHistory.description.desktop');
  }
}
