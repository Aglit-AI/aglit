const isUsableDownloadStreamId = (value: unknown): value is string => {
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  // Browser/window stream IDs are not valid for check_download_progress.
  if (/^\d+$/.test(trimmed)) {
    return false;
  }
  if (/^(window|display):\d+(?::|$)/i.test(trimmed)) {
    return false;
  }
  if (trimmed.startsWith('desktop:')) {
    return false;
  }
  return true;
};

const extractStreamIdFromText = (value: unknown): string | null => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return null;
  }
  const match = value.match(/Stream ID:\s*([A-Za-z0-9._:-]+)/i);
  if (!match || !match[1]) {
    return null;
  }
  const candidate = match[1].trim();
  return isUsableDownloadStreamId(candidate) ? candidate : null;
};

export const resolveDownloadStreamId = (
  meta: Record<string, unknown> | null | undefined
): string => {
  if (!meta || typeof meta !== 'object') {
    return '';
  }

  const directCandidates = [
    meta.downloadStreamId,
    meta.download_stream_id,
    meta.streamId,
    meta.stream_id,
  ];
  for (const candidate of directCandidates) {
    if (isUsableDownloadStreamId(candidate)) {
      return candidate.trim();
    }
  }

  const content = Array.isArray(meta.content) ? meta.content : [];
  for (const entry of content) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    const text = (entry as Record<string, unknown>).text;
    const parsed = extractStreamIdFromText(text);
    if (parsed) {
      return parsed;
    }
  }

  return '';
};
