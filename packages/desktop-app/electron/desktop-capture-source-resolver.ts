export type DesktopCaptureSourceLike = {
  id?: string | number | null;
  name?: string | null;
  display_id?: string | number | null;
  displayId?: string | number | null;
};

export type ElectronDisplayLike = {
  id?: string | number | null;
  primary?: boolean;
};

const normalizeString = (value: unknown): string | null => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const key of ['id', 'displayId', 'display_id', 'sourceId', 'uuid']) {
      const normalized = normalizeString(record[key]);
      if (normalized) {
        return normalized;
      }
    }
  }
  return null;
};

const isPositiveIntegerString = (value: string): boolean => /^[1-9]\d*$/.test(value);

const sortDisplaysForIndexMapping = (
  displays: ElectronDisplayLike[]
): Array<ElectronDisplayLike & { id: string }> =>
  displays
    .map(display => {
      const id = normalizeString(display.id);
      return id ? { ...display, id } : null;
    })
    .filter((display): display is ElectronDisplayLike & { id: string } => display !== null)
    .sort((a, b) => {
      const aPrimary = a.primary ? 0 : 1;
      const bPrimary = b.primary ? 0 : 1;
      if (aPrimary !== bPrimary) {
        return aPrimary - bPrimary;
      }
      return a.id.localeCompare(b.id, undefined, { numeric: true });
    });

const findSourceByDisplayIdentity = (
  sources: DesktopCaptureSourceLike[],
  requestedDisplayId: string
): DesktopCaptureSourceLike | null =>
  sources.find(source => {
    const identities = [
      normalizeString(source.display_id),
      normalizeString(source.displayId),
      normalizeString(source.id),
      normalizeString(source.name),
    ].filter((value): value is string => Boolean(value));
    return identities.includes(requestedDisplayId);
  }) ?? null;

export const matchDesktopCaptureScreenSource = (params: {
  sources: DesktopCaptureSourceLike[];
  requestedDisplayId: string;
  platform?: NodeJS.Platform;
  displays?: ElectronDisplayLike[];
}): DesktopCaptureSourceLike | null => {
  const { sources, requestedDisplayId, platform = process.platform, displays = [] } = params;

  const exactMatch = findSourceByDisplayIdentity(sources, requestedDisplayId);
  if (exactMatch) {
    return exactMatch;
  }

  if (!isPositiveIntegerString(requestedDisplayId)) {
    return null;
  }

  const orderedDisplays = sortDisplaysForIndexMapping(displays);
  const requestedIndex = Number.parseInt(requestedDisplayId, 10) - 1;
  const mappedDisplay = orderedDisplays[requestedIndex] ?? null;
  if (mappedDisplay) {
    const mappedMatch = findSourceByDisplayIdentity(sources, mappedDisplay.id);
    if (mappedMatch) {
      return mappedMatch;
    }
  }

  if (orderedDisplays.length === 1 && sources.length === 1 && requestedDisplayId === '1') {
    return sources[0] ?? null;
  }

  if (platform === 'darwin') {
    const indexedSource = sources[requestedIndex] ?? null;
    if (indexedSource) {
      return indexedSource;
    }
  }

  return null;
};
