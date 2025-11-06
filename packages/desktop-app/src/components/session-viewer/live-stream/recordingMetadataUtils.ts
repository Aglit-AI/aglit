type NormalizedStreamKind = 'browser' | 'desktop' | 'terminal' | 'annotation' | 'asset' | 'other';

interface RecordingMetadataInfo {
  streamId?: string | null;
  streamSanitizedId?: string | null;
  streamKind?: string | null;
  streamLabel?: string | null;
  bundleId?: string | null;
  windowIndex?: number | null;
  windowNumber?: number | null;
  turnIndex?: number | null;
}

interface RecordingCandidateBase extends RecordingMetadataInfo {
  path: string;
  thumbnail?: string | null;
  updatedAt?: number;
  durationMs?: number;
}

const toNonEmptyString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const toFiniteNumber = (value: unknown): number | null => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  return value;
};

const sanitizeIdentifier = (value: string | null | undefined): string | null => {
  if (!value || typeof value !== 'string') {
    return null;
  }
  const replaced = value.replace(/[^a-zA-Z0-9-_]+/g, '_');
  const condensed = replaced.replace(/_+/g, '_').replace(/^_+|_+$/g, '');
  if (!condensed) {
    return null;
  }
  return condensed.toLowerCase();
};

const buildRecordingMetadata = (
  overrides?: Record<string, unknown> | null,
  fallback?: Record<string, unknown> | null,
  defaults?: RecordingMetadataInfo
): RecordingMetadataInfo => {
  const sources: Array<Record<string, unknown>> = [];
  if (overrides && typeof overrides === 'object') {
    sources.push(overrides);
  }
  if (fallback && typeof fallback === 'object') {
    sources.push(fallback);
  }

  const pickString = (keys: string[], defaultValue?: string | null): string | null => {
    for (const source of sources) {
      for (const key of keys) {
        const candidate = toNonEmptyString(source[key]);
        if (candidate) {
          return candidate;
        }
      }
    }
    return toNonEmptyString(defaultValue ?? null);
  };

  const pickNumber = (keys: string[], defaultValue?: number | null): number | null => {
    for (const source of sources) {
      for (const key of keys) {
        const candidate = toFiniteNumber(source[key]);
        if (candidate !== null) {
          return candidate;
        }
      }
    }
    if (typeof defaultValue === 'number' && Number.isFinite(defaultValue)) {
      return defaultValue;
    }
    return null;
  };

  const streamId = pickString(['streamId', 'recordingStreamId'], defaults?.streamId ?? null);
  const streamKind = pickString(['streamKind', 'streamType'], defaults?.streamKind ?? null);
  const streamLabel = pickString(['streamLabel', 'label', 'title'], defaults?.streamLabel ?? null);
  const bundleId = pickString(
    ['desktopAppleBundleId', 'appBundleId', 'bundleId'],
    defaults?.bundleId ?? null
  );
  const explicitSanitized = pickString(
    ['streamSanitizedId', 'sanitizedStreamId', 'stream_id_sanitized'],
    defaults?.streamSanitizedId ?? null
  );
  const streamSanitizedId =
    explicitSanitized ?? sanitizeIdentifier(streamId ?? undefined) ?? defaults?.streamSanitizedId ?? null;

  let windowIndex = pickNumber(['windowIndex'], defaults?.windowIndex ?? null);
  let windowNumber = pickNumber(['windowNumber'], defaults?.windowNumber ?? null);
  const turnIndex = pickNumber(['turnIndex'], defaults?.turnIndex ?? null);

  if (windowIndex === null && windowNumber !== null) {
    windowIndex = windowNumber - 1;
  }
  if (windowNumber === null && windowIndex !== null) {
    windowNumber = windowIndex + 1;
  }

  return {
    streamId: streamId ?? null,
    streamSanitizedId: streamSanitizedId ?? null,
    streamKind: streamKind ?? null,
    streamLabel: streamLabel ?? null,
    bundleId: bundleId ?? null,
    windowIndex: windowIndex ?? null,
    windowNumber: windowNumber ?? null,
    turnIndex: turnIndex ?? null,
  };
};

const normalizeStreamKind = (value?: string | null): NormalizedStreamKind | null => {
  if (!value || typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  switch (normalized) {
    case 'browser':
      return 'browser';
    case 'app':
    case 'desktop':
      return 'desktop';
    case 'terminal':
      return 'terminal';
    case 'annotation':
      return 'annotation';
    case 'asset':
      return 'asset';
    default:
      return 'other';
  }
};

const isRecordingCandidateRelevant = (
  candidate: RecordingCandidateBase,
  streamId: string | null,
  targetKind: NormalizedStreamKind,
  targetBundleId?: string | null,
  targetSanitizedStreamId?: string | null
): boolean => {
  if (streamId && candidate.streamId && candidate.streamId !== streamId) {
    return false;
  }
  const candidateKind = normalizeStreamKind(candidate.streamKind);
  if (candidateKind && candidateKind !== 'other' && candidateKind !== targetKind) {
    return false;
  }
  if (targetSanitizedStreamId) {
    const candidateSanitized = candidate.streamSanitizedId
      ? sanitizeIdentifier(candidate.streamSanitizedId)
      : sanitizeIdentifier(candidate.streamId ?? null);
    if (candidateSanitized && candidateSanitized !== targetSanitizedStreamId) {
      return false;
    }
    if (!candidateSanitized) {
      const pathValue = typeof candidate.path === 'string' ? candidate.path.toLowerCase() : '';
      if (!pathValue.includes(targetSanitizedStreamId)) {
        return false;
      }
    }
  }
  if (
    targetBundleId &&
    candidate.bundleId &&
    candidate.bundleId !== targetBundleId &&
    targetKind === 'desktop'
  ) {
    return false;
  }
  return true;
};

const formatRecordingLabels = (
  candidate: RecordingCandidateBase,
  fallbackTitle: string | null
): { displayLabel: string; badgeLabel: string | null } => {
  const parts: string[] = [];
  if (typeof candidate.turnIndex === 'number' && Number.isFinite(candidate.turnIndex)) {
    parts.push(`Turn ${candidate.turnIndex + 1}`);
  }
  if (candidate.streamLabel) {
    parts.push(candidate.streamLabel);
  }
  const windowNumber =
    candidate.windowNumber ??
    (typeof candidate.windowIndex === 'number' ? candidate.windowIndex + 1 : null);
  if (typeof windowNumber === 'number' && Number.isFinite(windowNumber)) {
    parts.push(`Window #${windowNumber}`);
  }

  const displayLabel = parts.length > 0 ? parts.join(' • ') : fallbackTitle ?? 'Recording';
  const badgeLabel = candidate.bundleId ?? null;

  return { displayLabel, badgeLabel };
};

export type {
  NormalizedStreamKind,
  RecordingMetadataInfo,
  RecordingCandidateBase,
};

export {
  toNonEmptyString,
  sanitizeIdentifier,
  buildRecordingMetadata,
  normalizeStreamKind,
  isRecordingCandidateRelevant,
  formatRecordingLabels,
};
