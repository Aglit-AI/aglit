import { SESSION_ASSET_SCHEME } from '../../utils/sessionAssetUtils';

export type SessionType = 'browser' | 'terminal' | 'desktop';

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

export function formatRelativeTime(dateString: string): string {
  const date = new Date(dateString);
  const now = new Date();
  const diffInSeconds = Math.floor((now.getTime() - date.getTime()) / 1000);

  if (diffInSeconds < 60) return 'Just now';
  if (diffInSeconds < 3600) return `${Math.floor(diffInSeconds / 60)} minutes ago`;
  if (diffInSeconds < 86400) return `${Math.floor(diffInSeconds / 3600)} hours ago`;

  const days = Math.floor(diffInSeconds / 86400);
  if (days < 7) return `${days} days ago`;
  return date.toLocaleDateString();
}

export function formatDuration(startTime: string, endTime?: string, isActive?: boolean): string {
  const start = new Date(startTime);
  const end = endTime ? new Date(endTime) : new Date();

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return isActive ? 'Active session' : 'Session completed';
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
  return isActive ? `Active for ${label}` : `Completed in ${label}`;
}

export function getEmptyStateMessage(type: SessionType) {
  switch (type) {
    case 'browser':
      return {
        title: 'No browser sessions yet',
        description: 'Launch this profile to start tracking browsing sessions.',
      };
    case 'terminal':
      return {
        title: 'No terminal sessions yet',
        description: 'Launch this profile to start tracking terminal history.',
      };
    case 'desktop':
      return {
        title: 'No desktop sessions yet',
        description: 'Use apps with this profile to start tracking sessions.',
      };
  }
}

export function getDescription(type: SessionType) {
  switch (type) {
    case 'browser':
      return 'Review recent browsing activity launched with this profile.';
    case 'terminal':
      return 'Inspect recent terminal sessions launched from this profile.';
    case 'desktop':
      return 'Review desktop app sessions associated with this profile.';
  }
}
