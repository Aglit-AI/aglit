export interface ApprovalResource {
  uri: string;
  label?: string;
}

const decodeSegment = (segment: string): string | null => {
  try {
    const value = decodeURIComponent(segment);
    return value.trim() && value !== '.' && value !== '..' && !/[\/\\%\u0000-\u001f\u007f]/.test(value)
      ? value
      : null;
  } catch {
    return null;
  }
};

export function readApprovalResource(value: unknown): ApprovalResource | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { uri, label } = value as Record<string, unknown>;
  if (typeof uri !== 'string' || uri.length > 1024 || /[\s\\#]/u.test(uri)) return undefined;
  const live = /^\/session-resources\/([^/?]+)\/([^/?]+)\/([^/?]+)(?:\?deviceId=([^&?]+))?$/.exec(uri);
  const asset = /^\/session-assets\/([^/?]+)\/([^/?]+)\/([^?]+)$/.exec(uri);
  if (live) {
    if (live.slice(1).some(segment => segment !== undefined && !decodeSegment(segment))) return undefined;
  } else if (asset) {
    if ([asset[1], asset[2], ...asset[3].split('/')].some(segment => !decodeSegment(segment))) return undefined;
  } else {
    return undefined;
  }
  const safeLabel = typeof label === 'string' ? label.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 64) : '';
  return { uri, ...(safeLabel ? { label: safeLabel } : {}) };
}

export function isApprovalAssetInScope(uri: string, employeeId: string, sessionId: string): boolean {
  const match = /^\/session-assets\/([^/]+)\/([^/]+)\//.exec(uri);
  return Boolean(match && decodeSegment(match[1]) === employeeId && decodeSegment(match[2]) === sessionId);
}
